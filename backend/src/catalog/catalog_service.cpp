#include "catalog_service.hpp"

#include "conversion/utf8.hpp"
#include "db/catalog_repository.hpp"
#include "db/database.hpp"
#include "db/order_repository.hpp"
#include "domain/arithmetic.hpp"
#include "oms/market_queue.hpp"

#include <algorithm>
#include <stdexcept>
#include <string_view>
#include <utility>

namespace exchange::catalog {
    namespace {
        template <typename T> auto complete(Completion<T> done) {
            return [done = std::move(done)](auto result) {
                if (!result) {
                    done(std::unexpected(Failure{result.error()}));
                }
                else if (!*result) {
                    done(std::unexpected(Failure{result->error()}));
                }
                else {
                    done(std::move(**result));
                }
            };
        }

        template <typename T, typename Query>
        void submit(database::Database& db, Query query, Completion<T> done) {
            db.query(std::move(query), complete(std::move(done)));
        }

        bool validSymbol(std::string_view symbol) {
            return !symbol.empty() && symbol.size() <= 16 &&
                   std::ranges::all_of(symbol, [](char c) {
                       return (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9');
                   });
        }

        bool validDetails(const AssetDetails& details) {
            const auto length = conversion::countCodePoints(details.name, false);
            return length && *length <= 64 &&
                   details.name.find_first_not_of(' ') != std::string::npos &&
                   details.decimals >= 0 && details.decimals <= 20;
        }

        std::expected<void, Error> validateParameters(
            const database::CatalogRepository& repository,
            database::Transaction& tx,
            types::AssetId base,
            types::AssetId quote,
            const TradingParameters& parameters
        ) {
            if (base == quote) {
                return std::unexpected(Error::InvalidPair);
            }
            const auto assets = repository.lockMarketAssets(tx, base, quote);
            if (assets.size() != 2) {
                return std::unexpected(Error::AssetNotFound);
            }

            const auto& baseAsset = assets[assets[0].id == base ? 0 : 1];
            const auto& quoteAsset = assets[assets[0].id == quote ? 0 : 1];
            try {
                (void)types::MarketRules{
                    parameters.tickSize,
                    parameters.quantityStep,
                    parameters.minQuantity,
                    baseAsset.details.decimals,
                    quoteAsset.details.decimals
                };
            }
            catch (const std::invalid_argument&) {
                return std::unexpected(Error::InvalidParameters);
            }

            return {};
        }
    }

    CatalogService::CatalogService(
        database::Database& db,
        const database::CatalogRepository& repository,
        oms::MarketQueue& marketQueue
    )
        : _db(db), _repository(repository), _marketQueue(marketQueue) {}

    void CatalogService::listAssets(
        std::optional<types::AssetId> after,
        Completion<std::vector<Asset>> done
    ) {
        submit(
            _db,
            [this, after](database::Transaction& tx) -> std::expected<std::vector<Asset>, Error> {
                return _repository.listAssets(tx, after);
            },
            std::move(done)
        );
    }

    void CatalogService::listMarkets(
        std::optional<types::MarketId> after,
        Completion<std::vector<Market>> done
    ) {
        submit(
            _db,
            [this, after](database::Transaction& tx) -> std::expected<std::vector<Market>, Error> {
                return _repository.listMarkets(tx, after);
            },
            std::move(done)
        );
    }

    void CatalogService::createAsset(NewAsset input, Completion<Asset> done) {
        if (!validSymbol(input.symbol) || !validDetails(input.details)) {
            done(std::unexpected(Failure{Error::InvalidAsset}));
            return;
        }

        submit(
            _db,
            [this, input = std::move(input)](database::Transaction& tx)
                -> std::expected<Asset, Error> { return _repository.insertAsset(tx, input); },
            std::move(done)
        );
    }

    void CatalogService::updateAsset(
        types::AssetId id,
        AssetDetails details,
        Completion<Asset> done
    ) {
        if (!validDetails(details)) {
            done(std::unexpected(Failure{Error::InvalidAsset}));
            return;
        }
        submit(
            _db,
            [this, id, details = std::move(details)](database::Transaction& tx)
                -> std::expected<Asset, Error> {
                const auto asset = _repository.lockAsset(tx, id);
                if (!asset) {
                    return std::unexpected(Error::AssetNotFound);
                }

                if (asset->details.decimals != details.decimals && _repository.assetInUse(tx, id)) {
                    return std::unexpected(Error::AssetPrecisionInUse);
                }

                return _repository.updateAsset(tx, id, details);
            },
            std::move(done)
        );
    }

    void CatalogService::createMarket(NewMarket input, Completion<Market> done) {
        submit(
            _db,
            [this,
             input = std::move(input)](database::Transaction& tx) -> std::expected<Market, Error> {
                if (const auto valid = validateParameters(
                        _repository,
                        tx,
                        input.baseAssetId,
                        input.quoteAssetId,
                        input.parameters
                    );
                    !valid) {
                    return std::unexpected(valid.error());
                }
                return _repository.insertMarket(tx, input);
            },
            std::move(done)
        );
    }

    void CatalogService::updateMarket(
        types::MarketId id,
        TradingParameters parameters,
        Completion<Market> done
    ) {
        _marketQueue.query(
            _db,
            id,
            [this, id, parameters = std::move(parameters)](database::Transaction& tx)
                -> std::expected<Market, Error> {
                const auto market = _repository.lockMarket(tx, id);
                if (!market) {
                    return std::unexpected(Error::MarketNotFound);
                }

                if (market->parameters == parameters) {
                    return *market;
                }

                if (market->status == types::MarketStatus::Active) {
                    return std::unexpected(Error::MarketActive);
                }

                if (_repository.hasOpenOrders(tx, id)) {
                    return std::unexpected(Error::OpenOrders);
                }

                if (const auto valid = validateParameters(
                        _repository,
                        tx,
                        market->baseAssetId,
                        market->quoteAssetId,
                        parameters
                    );
                    !valid) {
                    return std::unexpected(valid.error());
                }

                return _repository.updateParameters(tx, id, parameters);
            },
            complete(std::move(done))
        );
    }

    void CatalogService::setMarketStatus(
        types::MarketId id,
        types::MarketStatus status,
        Completion<Market> done
    ) {
        if (status != types::MarketStatus::Active && status != types::MarketStatus::Inactive) {
            done(std::unexpected(Failure{Error::InvalidStatus}));
            return;
        }
        _marketQueue.queryWithBook(
            _db,
            id,
            [this, id, status](database::Transaction& tx) -> std::expected<Market, Error> {
                const auto market = _repository.lockMarket(tx, id);
                if (!market) {
                    return std::unexpected(Error::MarketNotFound);
                }

                if (market->status == status) {
                    return *market;
                }

                if (status == types::MarketStatus::Active && _repository.hasOpenOrders(tx, id)) {
                    return std::unexpected(Error::OpenOrders);
                }

                if (status == types::MarketStatus::Inactive &&
                    !database::OrderRepository{}.cancelResting(tx, id)) {
                    return std::unexpected(Error::OpenOrders);
                }

                return _repository.updateStatus(tx, id, status);
            },
            [](oms::MarketQueue::BookSlot book, const std::expected<Market, Error>& result) {
                if (result && result->status == types::MarketStatus::Inactive) {
                    book->reset();
                }
            },
            complete(std::move(done))
        );
    }
}
