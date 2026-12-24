#pragma once

#include "catalog/catalog.hpp"
#include "db/status.hpp"

#include <expected>
#include <functional>
#include <optional>
#include <variant>
#include <vector>

namespace exchange::database {
    class CatalogRepository;
    class Database;
}

namespace exchange::oms {
    class MarketQueue;
}

namespace exchange::catalog {
    enum class Error {
        InvalidAsset,
        InvalidPair,
        InvalidParameters,
        InvalidStatus,
        AssetNotFound,
        MarketNotFound,
        AssetPrecisionInUse,
        MarketActive,
        OpenOrders,
    };

    using Failure = std::variant<Error, database::Status>;

    template <typename T> using Completion = std::function<void(std::expected<T, Failure>)>;

    class CatalogService {
        private:
            database::Database& _db;
            const database::CatalogRepository& _repository;
            oms::MarketQueue& _marketQueue;

        public:
            CatalogService(
                database::Database& db,
                const database::CatalogRepository& repository,
                oms::MarketQueue& marketQueue
            );

            void listAssets(
                std::optional<types::AssetId> after,
                Completion<std::vector<Asset>> done
            );
            void listMarkets(
                std::optional<types::MarketId> after,
                Completion<std::vector<Market>> done
            );
            void createAsset(NewAsset input, Completion<Asset> done);
            void updateAsset(types::AssetId id, AssetDetails details, Completion<Asset> done);
            void createMarket(NewMarket input, Completion<Market> done);
            void updateMarket(
                types::MarketId id,
                TradingParameters parameters,
                Completion<Market> done
            );

            // До массовой отмены в T04 статус меняется только без открытых ордеров.
            void setMarketStatus(
                types::MarketId id,
                types::MarketStatus status,
                Completion<Market> done
            );
    };
}
