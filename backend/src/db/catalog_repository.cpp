#include "catalog_repository.hpp"

#include "db/database.hpp"
#include "db/domain_sql.hpp"

namespace exchange::database {
    namespace {
        catalog::Asset readAsset(const pqxx::row_ref& row) {
            return {
                row["id"].as<types::AssetId>(),
                row["symbol"].as<std::string>(),
                {row["name"].as<std::string>(), row["decimals"].as<std::int16_t>()}
            };
        }

        catalog::Market readMarket(const pqxx::row_ref& row) {
            return {
                row["id"].as<types::MarketId>(),
                row["base_asset_id"].as<types::AssetId>(),
                row["quote_asset_id"].as<types::AssetId>(),
                {row["tick_size"].as<types::Price>(),
                 row["quantity_step"].as<types::Quantity>(),
                 row["min_quantity"].as<types::Quantity>()},
                row["status"].as<types::MarketStatus>()
            };
        }

        template <typename T>
        std::vector<T> readRows(const pqxx::result& rows, T (*read)(const pqxx::row_ref&)) {
            std::vector<T> result;
            result.reserve(rows.size());
            for (const auto row : rows) {
                result.push_back(read(row));
            }
            return result;
        }
    }

    std::vector<catalog::Asset>
    CatalogRepository::listAssets(Transaction& tx, std::optional<types::AssetId> after) const {
        return readRows(
            tx.exec(
                "SELECT * FROM assets WHERE $1::bigint IS NULL OR id > $1 ORDER BY id LIMIT $2",
                pqxx::params{after, catalog::pageSize + 1}
            ),
            readAsset
        );
    }

    std::vector<catalog::Market>
    CatalogRepository::listMarkets(Transaction& tx, std::optional<types::MarketId> after) const {
        return readRows(
            tx.exec(
                "SELECT * FROM markets WHERE $1::bigint IS NULL OR id > $1 ORDER BY id LIMIT $2",
                pqxx::params{after, catalog::pageSize + 1}
            ),
            readMarket
        );
    }

    std::vector<catalog::Asset> CatalogRepository::lockMarketAssets(
        Transaction& tx,
        types::AssetId base,
        types::AssetId quote
    ) const {
        return readRows(
            tx.exec(
                "SELECT * FROM assets WHERE id IN ($1, $2) ORDER BY id FOR SHARE",
                pqxx::params{base, quote}
            ),
            readAsset
        );
    }

    std::optional<catalog::Asset>
    CatalogRepository::lockAsset(Transaction& tx, types::AssetId id) const {
        const auto rows =
            tx.exec("SELECT * FROM assets WHERE id = $1 FOR UPDATE", pqxx::params{id});
        if (rows.empty()) {
            return std::nullopt;
        }
        return readAsset(rows.one_row_ref());
    }

    bool CatalogRepository::assetInUse(Transaction& tx, types::AssetId id) const {
        return tx
            .exec(
                R"sql(
                SELECT EXISTS (SELECT 1 FROM accounts WHERE asset_id = $1) OR
                    EXISTS (SELECT 1 FROM markets WHERE base_asset_id = $1 OR quote_asset_id = $1)
            )sql",
                pqxx::params{id}
            )
            .one_row_ref()[0]
            .as<bool>();
    }

    catalog::Asset
    CatalogRepository::insertAsset(Transaction& tx, const catalog::NewAsset& input) const {
        return readAsset(
            tx.exec(
                  "INSERT INTO assets (symbol, name, decimals) VALUES ($1, $2, $3) RETURNING *",
                  pqxx::params{input.symbol, input.details.name, input.details.decimals}
            )
                .one_row_ref()
        );
    }

    catalog::Asset CatalogRepository::updateAsset(
        Transaction& tx,
        types::AssetId id,
        const catalog::AssetDetails& details
    ) const {
        return readAsset(
            tx.exec(
                  "UPDATE assets SET name = $2, decimals = $3 WHERE id = $1 RETURNING *",
                  pqxx::params{id, details.name, details.decimals}
            )
                .one_row_ref()
        );
    }

    std::optional<catalog::Market>
    CatalogRepository::lockMarket(Transaction& tx, types::MarketId id) const {
        const auto rows =
            tx.exec("SELECT * FROM markets WHERE id = $1 FOR UPDATE", pqxx::params{id});
        if (rows.empty()) {
            return std::nullopt;
        }
        return readMarket(rows.one_row_ref());
    }

    bool CatalogRepository::hasOpenOrders(Transaction& tx, types::MarketId id) const {
        return tx
            .exec(
                R"sql(
                SELECT EXISTS (
                    SELECT 1 FROM orders
                    WHERE market_id = $1 AND status IN ('OPEN', 'PARTIALLY_FILLED')
                )
            )sql",
                pqxx::params{id}
            )
            .one_row_ref()[0]
            .as<bool>();
    }

    catalog::Market
    CatalogRepository::insertMarket(Transaction& tx, const catalog::NewMarket& input) const {
        const auto& [tickSize, quantityStep, minQuantity] = input.parameters;
        return readMarket(tx.exec(
                                R"sql(
                INSERT INTO markets (
                    base_asset_id, quote_asset_id, tick_size, quantity_step, min_quantity, status
                )
                VALUES ($1, $2, $3, $4, $5, 'INACTIVE')
                RETURNING *
            )sql",
                                pqxx::params{
                                    input.baseAssetId,
                                    input.quoteAssetId,
                                    tickSize,
                                    quantityStep,
                                    minQuantity
                                }
        )
                              .one_row_ref());
    }

    catalog::Market CatalogRepository::updateParameters(
        Transaction& tx,
        types::MarketId id,
        const catalog::TradingParameters& parameters
    ) const {
        return readMarket(tx.exec(
                                R"sql(
                UPDATE markets
                SET tick_size = $2, quantity_step = $3, min_quantity = $4
                WHERE id = $1
                RETURNING *
            )sql",
                                pqxx::params{
                                    id,
                                    parameters.tickSize,
                                    parameters.quantityStep,
                                    parameters.minQuantity
                                }
        )
                              .one_row_ref());
    }

    catalog::Market CatalogRepository::updateStatus(
        Transaction& tx,
        types::MarketId id,
        types::MarketStatus status
    ) const {
        return readMarket(tx.exec(
                                "UPDATE markets SET status = $2 WHERE id = $1 RETURNING *",
                                pqxx::params{id, status}
        )
                              .one_row_ref());
    }
}
