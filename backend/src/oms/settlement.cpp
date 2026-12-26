#include "settlement.hpp"

#include "app/metrics.hpp"

#include "db/account_repository.hpp"
#include "db/database.hpp"
#include "db/domain_sql.hpp"
#include "db/order_repository.hpp"
#include "db/reservation_repository.hpp"
#include "ledger/ledger_service.hpp"
#include "matching/order_book.hpp"

#include <algorithm>
#include <array>
#include <stdexcept>
#include <string>
#include <utility>

namespace exchange::oms {
    namespace {
        using namespace types;

        void validatePair(const Order& maker, const Order& taker, const matching::Fill& fill) {
            const bool validMaker =
                maker.type == OrderType::Limit && !maker.progress.matchingPending;
            const bool validTaker = taker.progress.matchingPending;
            const bool oppositeSides = maker.side != taker.side;
            const bool differentOwners = maker.userId != taker.userId;

            if (!validMaker || !validTaker || !oppositeSides || !differentOwners) {
                throw std::domain_error("Invalid maker and taker pair");
            }

            if (maker.price != fill.price) {
                throw std::domain_error("Execution price must equal the maker price");
            }

            if (taker.price) {
                const bool crosses = taker.side == OrderSide::Buy ? fill.price <= *taker.price
                                                                  : fill.price >= *taker.price;
                if (!crosses) {
                    throw std::domain_error("Execution price exceeds the taker limit");
                }
            }
        }

        Amount buyReserveAfterFill(
            const Order& buy,
            OrderProgress& progress,
            const database::Reservation& reserve,
            const matching::Fill& fill,
            const MarketRules& rules
        ) {
            const Amount zero{Decimal{}};
            const auto quantityLeft = buy.quantity - progress.filledQuantity;

            if (buy.type == OrderType::Limit) {
                return notional(*buy.price, quantityLeft);
            }

            const auto budgetLeft = reserve.remaining - fill.amount;

            if (quantityLeft.value().isZero()) {
                return zero;
            }

            // Если даже по текущей цене шаг недоступен, следующий ASK дешевле не будет.
            const auto affordableQuantity =
                rules.marketBuyQuantity(budgetLeft, fill.price, quantityLeft, quantityLeft);

            if (affordableQuantity.value().isZero()) {
                progress.status = OrderStatus::Canceled;
                progress.matchingPending = false;
                return zero;
            }

            return budgetLeft;
        }

        std::pair<AccountId, AccountId> receivingAccounts(
            database::Transaction& tx,
            UserId buyer,
            UserId seller,
            const database::OrderMarket& market
        ) {
            using database::AccountRepository;
            auto [base, quote] = AccountRepository::findReceivingPair(
                tx,
                buyer,
                market.baseAssetId,
                seller,
                market.quoteAssetId
            );
            const auto openBase = [&] {
                if (!base) {
                    base = AccountRepository::getOrCreate(tx, buyer, market.baseAssetId);
                }
            };
            const auto openQuote = [&] {
                if (!quote) {
                    quote = AccountRepository::getOrCreate(tx, seller, market.quoteAssetId);
                }
            };

            // Открываем отсутствующие счета в порядке владельцев.
            if (buyer < seller) {
                openBase();
                openQuote();
            }
            else {
                openQuote();
                openBase();
            }
            return {*base, *quote};
        }
    }

    SettledTrade SettlementService::settle(
        database::Transaction& tx,
        types::MarketId marketId,
        const matching::Fill& fill
    ) {
        const database::OrderRepository orders;
        const auto market = orders.lockMarket(tx, marketId);
        if (market.status != types::MarketStatus::Active) {
            throw std::domain_error("Market is inactive");
        }

        const auto [first, second] = orders.lockActiveOrders(tx, marketId, fill.maker, fill.taker);
        const auto& maker = first.id == fill.maker ? first : second;
        const auto& taker = first.id == fill.taker ? first : second;

        validatePair(maker, taker, fill);
        market.rules.validatePrice(fill.price);
        if (notional(fill.price, fill.quantity) != fill.amount) {
            throw std::invalid_argument("Execution amount does not match price and quantity");
        }

        const auto& buy = maker.side == OrderSide::Buy ? maker : taker;
        const auto& sell = maker.side == OrderSide::Sell ? maker : taker;
        auto buyProgress = buy.afterFill(fill.quantity, market.rules);
        const auto sellProgress = sell.afterFill(fill.quantity, market.rules);

        using database::ReservationRepository;
        const auto [buyReserve, sellReserve] = ReservationRepository::readPair(tx, buy.id, sell.id);

        auto expectedQuantity = std::min(buy.remaining(), sell.remaining());
        if (buy.type == OrderType::Market) {
            expectedQuantity = market.rules.marketBuyQuantity(
                buyReserve.remaining,
                fill.price,
                buy.remaining(),
                sell.remaining()
            );
        }

        if (fill.quantity != expectedQuantity) {
            throw std::domain_error("Execution quantity no longer matches the order pair");
        }

        const auto buyReserveLeft =
            buyReserveAfterFill(buy, buyProgress, buyReserve, fill, market.rules);
        const types::Amount baseAmount{fill.quantity.value()};
        const types::Amount sellReserveLeft{(sell.quantity - sellProgress.filledQuantity).value()};
        const auto [buyerBase, sellerQuote] =
            receivingAccounts(tx, buy.userId, sell.userId, market);

        const auto tradeId =
            orders.insertTrade(tx, marketId, buy.id, sell.id, fill.price, fill.quantity);

        const std::array entries{
            ledger::Entry{buyerBase, baseAmount},
            ledger::Entry{sellReserve.account, types::Amount{-baseAmount.value()}},
            ledger::Entry{buyReserve.account, types::Amount{-fill.amount.value()}},
            ledger::Entry{sellerQuote, fill.amount}
        };

        const std::array reserves{
            ledger::ReservationUse{buyReserve.id, buyReserve.account, fill.amount, buyReserveLeft},
            ledger::ReservationUse{sellReserve.id, sellReserve.account, baseAmount, sellReserveLeft}
        };

        // Ledger блокирует счета и резервы по ID и сверяет остатки перед записью.
        const auto posting = ledger::LedgerService::post(tx, tradeId, entries, reserves);
        if (!posting) {
            throw std::domain_error(
                "Ledger rejected settlement with posting error " +
                std::to_string(static_cast<int>(posting.error()))
            );
        }

        // Обе строки уже заблокированы; возвращаем версии для обновления стакана после COMMIT.
        auto [settledBuy, settledSell] =
            orders.saveFillProgress(tx, buy.id, buyProgress, sell.id, sellProgress);

        if (maker.side == OrderSide::Buy) {
            return {tradeId, std::move(settledBuy), std::move(settledSell)};
        }

        return {tradeId, std::move(settledSell), std::move(settledBuy)};
    }

    std::optional<SettledTrade> SettlementService::confirmCommitted(
        database::Transaction& tx,
        types::MarketId market,
        const matching::Fill& fill
    ) {
        if (notional(fill.price, fill.quantity) != fill.amount) {
            return std::nullopt;
        }

        const database::OrderRepository orders;
        (void)orders.lockMarket(tx, market);

        constexpr auto query = R"sql(
            SELECT t.id
            FROM trades t
            JOIN ledger_transactions l ON l.trade_id = t.id
            WHERE t.market_id = $1 AND t.price = $4 AND t.quantity = $5 AND (
                (t.buy_order_id = $2 AND t.sell_order_id = $3) OR
                (t.buy_order_id = $3 AND t.sell_order_id = $2)
            )
        )sql";
        const auto params = pqxx::params{market, fill.maker, fill.taker, fill.price, fill.quantity};
        const auto rows = tx.exec(query, params);
        if (rows.empty()) {
            return std::nullopt;
        }

        auto maker = orders.find(tx, fill.maker);
        auto taker = orders.find(tx, fill.taker);
        if (!maker || !taker) {
            return std::nullopt;
        }

        const bool sameMarket = maker->marketId == market && taker->marketId == market;
        if (!sameMarket) {
            return std::nullopt;
        }

        return SettledTrade{
            rows.one_row_ref()[0].as<types::TradeId>(),
            std::move(*maker),
            std::move(*taker)
        };
    }

    void SettlementService::settleCommitted(
        database::Database& db,
        types::MarketId market,
        matching::Fill fill,
        std::function<void(Result)> done
    ) {
        done = [started = metrics::Clock::now(), callback = std::move(done)](Result result) {
            const auto outcome =
                result ? metrics::Outcome::Success : metrics::outcome(result.error());
            metrics::observe(metrics::Stage::Settlement, metrics::Clock::now() - started, outcome);
            callback(std::move(result));
        };
        db.query(
            [market, fill](database::Transaction& tx) { return settle(tx, market, fill); },
            [&db, market, fill, done = std::move(done)](Result result) mutable {
                resolveCommit(db, market, fill, std::move(result), std::move(done));
            }
        );
    }

    void SettlementService::resolveCommit(
        database::Database& db,
        types::MarketId market,
        matching::Fill fill,
        Result result,
        std::function<void(Result)> done
    ) {
        const bool uncertain = !result && result.error() == database::Status::CommitUnknown;
        if (!uncertain) {
            done(std::move(result));
            return;
        }

        db.query(
            [market, fill](database::Transaction& tx) {
                return confirmCommitted(tx, market, fill);
            },
            [done = std::move(done)](auto confirmed) {
                if (confirmed && *confirmed) {
                    done(std::move(**confirmed));
                }
                else {
                    done(std::unexpected(database::Status::CommitUnknown));
                }
            }
        );
    }
}
