#pragma once

#include "catalog/catalog.hpp"

#include <optional>
#include <vector>

namespace exchange::database {
    class Transaction;

    class CatalogRepository {
        public:
            std::vector<catalog::Asset> listAssets(
                Transaction& tx,
                std::optional<types::AssetId> after
            ) const;
            std::vector<catalog::Market> listMarkets(
                Transaction& tx,
                std::optional<types::MarketId> after
            ) const;

            // Блокировки активов берутся по ID и защищают точность до записи рынка.
            std::vector<catalog::Asset> lockMarketAssets(
                Transaction& tx,
                types::AssetId base,
                types::AssetId quote
            ) const;
            std::optional<catalog::Asset> lockAsset(Transaction& tx, types::AssetId id) const;
            bool assetInUse(Transaction& tx, types::AssetId id) const;
            catalog::Asset insertAsset(Transaction& tx, const catalog::NewAsset& input) const;
            catalog::Asset updateAsset(
                Transaction& tx,
                types::AssetId id,
                const catalog::AssetDetails& details
            ) const;

            // Использует тот же порядок блокировок, что и OMS.
            std::optional<catalog::Market> lockMarket(Transaction& tx, types::MarketId id) const;
            bool hasOpenOrders(Transaction& tx, types::MarketId id) const;
            catalog::Market insertMarket(Transaction& tx, const catalog::NewMarket& input) const;
            catalog::Market updateParameters(
                Transaction& tx,
                types::MarketId id,
                const catalog::TradingParameters& parameters
            ) const;
            catalog::Market updateStatus(
                Transaction& tx,
                types::MarketId id,
                types::MarketStatus status
            ) const;
    };
}
