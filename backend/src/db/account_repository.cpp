#include "account_repository.hpp"

#include "db/database.hpp"
#include "db/domain_sql.hpp"

#include <stdexcept>

namespace exchange::database {
    using namespace types;

    AccountId
    AccountRepository::getOrCreate(Transaction& tx, std::optional<UserId> owner, AssetId asset) {
        const auto inserted = tx.exec(
            R"sql(
                INSERT INTO accounts (user_id, asset_id, account_type)
                VALUES ($1, $2, $3)
                ON CONFLICT ON CONSTRAINT uq_accounts_owner_asset DO NOTHING
                RETURNING id
            )sql",
            pqxx::params{owner, asset, owner ? "USER" : "SYSTEM"}
        );
        if (!inserted.empty()) {
            return inserted.one_row()[0].as<AccountId>();
        }

        // При READ COMMITTED после ожидания конкурентной вставки нужен новый снимок.
        return tx
            .exec(
                "SELECT id FROM accounts WHERE user_id IS NOT DISTINCT FROM $1 AND asset_id = $2",
                pqxx::params{owner, asset}
            )
            .one_row()[0]
            .as<AccountId>();
    }

    std::array<std::optional<AccountId>, 2> AccountRepository::findReceivingPair(
        Transaction& tx,
        UserId buyer,
        AssetId base,
        UserId seller,
        AssetId quote
    ) {
        constexpr auto query = R"sql(
            SELECT (SELECT id FROM accounts WHERE user_id = $1 AND asset_id = $2),
                   (SELECT id FROM accounts WHERE user_id = $3 AND asset_id = $4)
        )sql";
        const auto row = tx.exec(query, pqxx::params{buyer, base, seller, quote}).one_row();
        return {row[0].as<std::optional<AccountId>>(), row[1].as<std::optional<AccountId>>()};
    }

    std::vector<AccountView> AccountRepository::list(Transaction& tx, UserId owner) {
        const auto rows = tx.exec(
            R"sql(
                SELECT a.id, a.asset_id, s.symbol, a.balance, r.reserved,
                       a.balance - r.reserved AS available
                FROM accounts a
                JOIN assets s ON s.id = a.asset_id
                CROSS JOIN LATERAL (
                    SELECT COALESCE(SUM(remaining_amount), 0) AS reserved
                    FROM reservations
                    WHERE account_id = a.id AND status = 'ACTIVE'
                ) r
                WHERE a.user_id = $1 AND a.account_type = 'USER'
                ORDER BY a.asset_id
            )sql",
            pqxx::params{owner}
        );

        std::vector<AccountView> accounts;
        accounts.reserve(rows.size());
        for (const auto& row : rows) {
            const auto available = row[5].as<Amount>();
            if (available.value().isNegative()) {
                throw std::logic_error("Active reservations exceed account balance");
            }
            accounts.push_back(
                {row[0].as<AccountId>(),
                 row[1].as<AssetId>(),
                 row[2].as<std::string>(),
                 row[3].as<Amount>(),
                 row[4].as<Amount>(),
                 available}
            );
        }
        return accounts;
    }
}
