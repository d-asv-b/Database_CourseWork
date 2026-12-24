#include "transfer_repository.hpp"

#include "db/database.hpp"
#include "db/domain_sql.hpp"

#include <stdexcept>

namespace exchange::database {
    namespace {
        transfers::Transfer readTransfer(const pqxx::row_ref& row, types::AssetId asset) {
            return {
                row["id"].as<types::FundTransferId>(),
                row["account_id"].as<types::AccountId>(),
                asset,
                row["direction"].as<types::TransferDirection>(),
                row["amount"].as<types::Amount>(),
                row["request_key"].as<std::string>(),
                row["status"].as<types::TransferStatus>(),
                row["created_at"].as<types::Timestamp>(),
                row["completed_at"].as<std::optional<types::Timestamp>>()
            };
        }
    }

    std::optional<int> TransferRepository::lockAssetPrecision(Transaction& tx, types::AssetId id) {
        const auto rows =
            tx.exec("SELECT decimals FROM assets WHERE id = $1 FOR KEY SHARE", pqxx::params{id});
        if (rows.empty()) {
            return std::nullopt;
        }
        return rows.one_row_ref()[0].as<int>();
    }

    std::optional<transfers::Transfer> TransferRepository::find(
        Transaction& tx,
        types::UserId owner,
        types::AssetId asset,
        const std::string& key
    ) {
        const auto rows = tx.exec(
            R"sql(
                SELECT f.*, a.asset_id
                FROM fund_transfers f
                JOIN accounts a ON a.id = f.account_id
                WHERE a.user_id = $1 AND a.asset_id = $2 AND f.request_key = $3
            )sql",
            pqxx::params{owner, asset, key}
        );
        if (rows.empty()) {
            return std::nullopt;
        }
        const auto row = rows.one_row_ref();
        return readTransfer(row, row["asset_id"].as<types::AssetId>());
    }

    types::FundTransferId TransferRepository::create(
        Transaction& tx,
        types::AccountId account,
        const transfers::Command& command
    ) {
        return tx
            .exec(
                R"sql(
                INSERT INTO fund_transfers (account_id, direction, amount, request_key)
                VALUES ($1, $2, $3, $4)
                RETURNING id
            )sql",
                pqxx::params{account, command.direction, command.amount, command.requestKey}
            )
            .one_row_ref()[0]
            .as<types::FundTransferId>();
    }

    transfers::Transfer TransferRepository::finish(
        Transaction& tx,
        types::FundTransferId id,
        types::AssetId asset,
        types::TransferStatus status
    ) {
        const auto rows = tx.exec(
            R"sql(
                UPDATE fund_transfers
                SET status = $2::varchar,
                    completed_at = CASE WHEN $2::varchar = 'COMPLETED'
                        THEN GREATEST(clock_timestamp(), created_at) END
                WHERE id = $1 AND status = 'PENDING'
                RETURNING *
            )sql",
            pqxx::params{id, status}
        );
        if (rows.empty()) {
            throw std::logic_error("Transfer is no longer pending");
        }
        return readTransfer(rows.one_row_ref(), asset);
    }

    std::vector<transfers::Transfer> TransferRepository::history(
        Transaction& tx,
        types::UserId owner,
        std::optional<types::FundTransferId> before
    ) {
        const auto rows = tx.exec(
            R"sql(
                SELECT f.*, a.asset_id
                FROM fund_transfers f
                JOIN accounts a ON a.id = f.account_id
                WHERE a.user_id = $1 AND ($2::bigint IS NULL OR f.id < $2)
                    AND f.status IN ('COMPLETED', 'REJECTED')
                ORDER BY f.id DESC
                LIMIT $3
            )sql",
            pqxx::params{owner, before, transfers::pageSize + 1}
        );
        std::vector<transfers::Transfer> items;
        items.reserve(rows.size());
        for (const auto row : rows) {
            items.push_back(readTransfer(row, row["asset_id"].as<types::AssetId>()));
        }
        return items;
    }
}
