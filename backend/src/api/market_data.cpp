#include "market_data.hpp"

#include "api/authorization.hpp"
#include "api/domain_json.hpp"
#include "api/http.hpp"
#include "db/database.hpp"
#include "db/market_data_repository.hpp"

#include <chrono>
#include <cstdint>
#include <map>
#include <optional>
#include <stdexcept>
#include <string>
#include <utility>
#include <vector>

#include <drogon/HttpAppFramework.h>
#include <drogon/HttpMiddleware.h>

namespace exchange::server {
    namespace {
        using namespace drogon;
        using namespace types;
        using namespace database;

        template <typename T>
        std::optional<T> parameter(const HttpRequestPtr& req, const std::string& name) {
            if (!req->parameters().contains(name)) {
                return std::nullopt;
            }
            return conversion::Text<T>::parse(req->getParameter(name));
        }

        int pageSize(const HttpRequestPtr& req, const std::string& name, int fallback) {
            const auto value = parameter<std::int64_t>(req, name).value_or(fallback);
            if (value < 1 || value > 100) {
                throw std::invalid_argument("Expected a value between 1 and 100.");
            }
            return static_cast<int>(value);
        }

        HttpResponsePtr missingMarket(const HttpRequestPtr& req) {
            return http::error(req, k404NotFound, "MARKET_NOT_FOUND", "Market not found.");
        }

        Json::Value priceLevels(const std::vector<PriceLevel>& levels) {
            Json::Value result(Json::arrayValue);
            for (const auto& level : levels) {
                Json::Value row;
                row["price"] = toJson(level.price);
                row["quantity"] = level.quantity;
                result.append(std::move(row));
            }
            return result;
        }

        std::optional<Price> bestPrice(const std::vector<PriceLevel>& levels) {
            if (levels.empty()) {
                return std::nullopt;
            }
            return levels.front().price;
        }

        Json::Value quote(MarketId market, const BookSnapshot& snapshot) {
            const auto bid = bestPrice(snapshot.bids);
            const auto ask = bestPrice(snapshot.asks);
            std::optional<Decimal> spread;
            if (bid && ask) {
                spread = ask->value() - bid->value();
            }

            Json::Value result;
            result["market_id"] = toJson(market);
            result["best_bid"] = toJson(bid);
            result["best_ask"] = toJson(ask);
            result["spread"] = toJson(spread);
            result["last_price"] = toJson(snapshot.lastPrice);
            return result;
        }

        void readBook(
            Database& db,
            MarketId market,
            const HttpRequestPtr& req,
            http::Callback callback,
            bool levels
        ) {
            const int depth = levels ? pageSize(req, "depth", 20) : 1;
            http::dispatch(
                req,
                std::move(callback),
                [&db, market, depth](auto done) {
                    db.query(
                        [market, depth](Transaction& tx) {
                            return MarketDataRepository::book(tx, market, depth);
                        },
                        std::move(done)
                    );
                },
                [req, market, levels](const std::optional<BookSnapshot>& result) {
                    if (!result) {
                        return missingMarket(req);
                    }
                    auto body = quote(market, *result);
                    if (levels) {
                        body["bids"] = priceLevels(result->bids);
                        body["asks"] = priceLevels(result->asks);
                    }
                    return http::json_response(body, k200OK);
                }
            );
        }

        CandleRange parseCandleRange(const HttpRequestPtr& req) {
            using namespace std::chrono_literals;
            static const std::map<std::string, std::chrono::seconds> intervals{
                {"1m", 1min},
                {"5m", 5min},
                {"15m", 15min},
                {"1h", 1h},
                {"4h", 4h},
                {"1d", 24h}
            };
            const auto interval = intervals.find(req->getParameter("interval"));
            const auto from = parameter<Timestamp>(req, "from");
            const auto to = parameter<Timestamp>(req, "to");
            const bool missingRange = !from || !to;
            if (missingRange || interval == intervals.end()) {
                throw std::invalid_argument("Expected from, to and a supported interval.");
            }
            if (*from >= *to) {
                throw std::invalid_argument("Expected a positive time range.");
            }

            // Считаем и неполные интервалы по краям диапазона, включая даты до эпохи Unix.
            constexpr int maxCandles = 500;
            const auto step = interval->second;
            const auto elapsed = from->time_since_epoch();
            const auto offset = (elapsed % step + step) % step;
            const auto firstBucket = *from - offset;
            if (*to > firstBucket + maxCandles * step) {
                throw std::invalid_argument("Candle range exceeds 500 intervals.");
            }
            return {*from, *to, step};
        }

        Json::Value renderCandles(const std::vector<Candle>& candles) {
            Json::Value items(Json::arrayValue);
            for (const auto& candle : candles) {
                Json::Value item;
                item["start"] = toJson(candle.start);
                item["open"] = toJson(candle.open);
                item["high"] = toJson(candle.high);
                item["low"] = toJson(candle.low);
                item["close"] = toJson(candle.close);
                item["volume"] = candle.volume;
                items.append(std::move(item));
            }
            Json::Value body;
            body["items"] = std::move(items);
            return body;
        }

        void readCandles(
            Database& db,
            MarketId market,
            const HttpRequestPtr& req,
            http::Callback callback
        ) {
            const auto range = parseCandleRange(req);
            http::dispatch(
                req,
                std::move(callback),
                [&db, market, range](auto done) {
                    db.query(
                        [market, range](Transaction& tx) {
                            return MarketDataRepository::candles(tx, market, range);
                        },
                        std::move(done)
                    );
                },
                [req](const std::optional<std::vector<Candle>>& candles) {
                    if (!candles) {
                        return missingMarket(req);
                    }
                    return http::json_response(renderCandles(*candles), k200OK);
                }
            );
        }

        HttpResponsePtr renderTrades(
            const HttpRequestPtr& req,
            const std::optional<TradePage>& result
        ) {
            if (!result) {
                return missingMarket(req);
            }
            if (!result->validCursor) {
                return http::error(
                    req,
                    k400BadRequest,
                    "INVALID_CURSOR",
                    "Cursor does not refer to a trade in this market."
                );
            }

            Json::Value items(Json::arrayValue);
            for (const auto& trade : result->items) {
                Json::Value item;
                item["id"] = toJson(trade.id);
                item["price"] = toJson(trade.price);
                item["quantity"] = toJson(trade.quantity);
                item["executed_at"] = toJson(trade.executedAt);
                items.append(std::move(item));
            }
            Json::Value body;
            body["items"] = std::move(items);
            body["next_before"] = toJson(result->nextBefore);
            return http::json_response(body, k200OK);
        }

        void readTrades(
            Database& db,
            MarketId market,
            const HttpRequestPtr& req,
            http::Callback callback
        ) {
            const TradeFilter filter{
                pageSize(req, "limit", 50),
                parameter<TradeId>(req, "before"),
                parameter<Timestamp>(req, "from"),
                parameter<Timestamp>(req, "to")
            };
            if (filter.before && filter.before->value() <= 0) {
                throw std::invalid_argument("Expected a positive trade identifier.");
            }
            const bool reversedRange = filter.from && filter.to && *filter.from >= *filter.to;
            if (reversedRange) {
                throw std::invalid_argument("Expected from to precede to.");
            }

            http::dispatch(
                req,
                std::move(callback),
                [&db, market, filter](auto done) {
                    db.query(
                        [market, filter](Transaction& tx) {
                            return MarketDataRepository::trades(tx, market, filter);
                        },
                        std::move(done)
                    );
                },
                [req](const std::optional<TradePage>& result) { return renderTrades(req, result); }
            );
        }

        template <typename Handler>
        void registerRead(
            const std::string& path,
            identity::SessionService& sessions,
            Handler read
        ) {
            drogon::app().registerHandler(
                path,
                [&sessions,
                 read](const HttpRequestPtr& req, http::Callback&& callback, std::string id) {
                    auto handler = requireAuthentication(
                        sessions,
                        [read, id = std::move(id)](
                            const HttpRequestPtr& authorized,
                            const identity::AuthContext&,
                            http::Callback&& reply
                        ) {
                            try {
                                const auto market = conversion::Text<MarketId>::parse(id);
                                if (market.value() <= 0) {
                                    throw std::invalid_argument(
                                        "Expected a positive market identifier."
                                    );
                                }
                                read(market, authorized, reply);
                            }
                            catch (const std::invalid_argument&) {
                                reply(
                                    http::error(
                                        authorized,
                                        k400BadRequest,
                                        "INVALID_QUERY",
                                        "Invalid market identifier or query parameters."
                                    )
                                );
                            }
                            catch (const std::overflow_error&) {
                                reply(
                                    http::error(
                                        authorized,
                                        k400BadRequest,
                                        "INVALID_QUERY",
                                        "Query parameter is out of range."
                                    )
                                );
                            }
                        }
                    );
                    handler(req, std::move(callback));
                },
                {Get, Options, HttpOptionsMiddleware::classTypeName()}
            );
        }
    }

    void registerMarketDataRoutes(Database& db, identity::SessionService& sessions) {
        registerRead(
            "/api/v1/markets/{1}/order-book",
            sessions,
            [&db](MarketId market, const HttpRequestPtr& req, http::Callback reply) {
                readBook(db, market, req, std::move(reply), true);
            }
        );
        registerRead(
            "/api/v1/markets/{1}/ticker",
            sessions,
            [&db](MarketId market, const HttpRequestPtr& req, http::Callback reply) {
                readBook(db, market, req, std::move(reply), false);
            }
        );
        registerRead(
            "/api/v1/markets/{1}/candles",
            sessions,
            [&db](MarketId market, const HttpRequestPtr& req, http::Callback reply) {
                readCandles(db, market, req, std::move(reply));
            }
        );
        registerRead(
            "/api/v1/markets/{1}/trades",
            sessions,
            [&db](MarketId market, const HttpRequestPtr& req, http::Callback reply) {
                readTrades(db, market, req, std::move(reply));
            }
        );
    }
}
