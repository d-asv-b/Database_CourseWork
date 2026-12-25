#include "ledger_repository.hpp"

#include "db/database.hpp"
#include "db/domain_sql.hpp"

#include <cstdint>
#include <stdexcept>
#include <string>
#include <variant>
#include <vector>

namespace exchange::database {
    namespace {
        template <typename Id> std::vector<std::int64_t> sqlIds(std::span<const Id> ids) {
            std::vector<std::int64_t> values;
            values.reserve(ids.size());
            for (const auto id : ids) {
                values.push_back(id.value());
            }
            return values;
        }

        struct SourceIds {
                std::optional<types::TradeId> trade;
                std::optional<types::FundTransferId> transfer;
        };

        SourceIds ids(const ledger::Source& source) {
            if (const auto* trade = std::get_if<types::TradeId>(&source)) {
                return {*trade, std::nullopt};
            }
            return {std::nullopt, std::get<types::FundTransferId>(source)};
        }

        void requireUpdated(const pqxx::result& result, std::size_t expected) {
            if (result.affected_rows() != expected) {
                throw std::logic_error("Ledger could not update the locked row");
            }
        }
    }

    std::optional<LedgerAccount> LedgerRepository::lockAccount(
        Transaction& tx,
        types::AccountId id
    ) {
        const auto accounts = lockAccounts(tx, std::span(&id, 1));
        if (accounts.empty()) {
            return std::nullopt;
        }
        return accounts.begin()->second;
    }

    std::map<types::AccountId, LedgerAccount> LedgerRepository::lockAccounts(
        Transaction& tx,
        std::span<const types::AccountId> ids
    ) {
        constexpr auto query = R"sql(
            SELECT a.id, a.asset_id, a.user_id, a.balance, s.decimals
            FROM accounts AS a
            JOIN assets AS s ON s.id = a.asset_id
            WHERE a.id = ANY($1::bigint[])
            ORDER BY a.id
            FOR UPDATE OF a
        )sql";
        std::map<types::AccountId, LedgerAccount> accounts;
        for (const auto row : tx.exec(query, tx.bind(sqlIds(ids)))) {
            accounts.emplace(
                row[0].as<types::AccountId>(),
                LedgerAccount{
                    row[1].as<types::AssetId>(),
                    row[2].as<std::optional<types::UserId>>(),
                    row[3].as<types::Amount>(),
                    row[4].as<int>()
                }
            );
        }
        return accounts;
    }

    std::map<types::ReservationId, LedgerReservation> LedgerRepository::lockReservations(
        Transaction& tx,
        std::span<const types::ReservationId> ids
    ) {
        constexpr auto query = R"sql(
            SELECT id, account_id, order_id, remaining_amount, status
            FROM reservations
            WHERE id = ANY($1::bigint[])
            ORDER BY id
            FOR UPDATE
        )sql";
        std::map<types::ReservationId, LedgerReservation> reservations;
        for (const auto row : tx.exec(query, tx.bind(sqlIds(ids)))) {
            reservations.emplace(
                row[0].as<types::ReservationId>(),
                LedgerReservation{
                    row[1].as<types::AccountId>(),
                    row[2].as<types::OrderId>(),
                    row[3].as<types::Amount>(),
                    row[4].as<types::ReservationStatus>()
                }
            );
        }
        return reservations;
    }

    std::map<types::AccountId, types::Amount> LedgerRepository::reserved(
        Transaction& tx,
        std::span<const types::AccountId> ids
    ) {
        // Отдельный снимок после блокировки счетов включает изменения предыдущего владельца.
        constexpr auto query = R"sql(
            SELECT account_id, SUM(remaining_amount)
            FROM reservations
            WHERE account_id = ANY($1::bigint[]) AND status = 'ACTIVE'
            GROUP BY account_id
        )sql";
        std::map<types::AccountId, types::Amount> totals;
        for (const auto id : ids) {
            totals.emplace(id, types::Amount{types::Decimal{}});
        }
        for (const auto row : tx.exec(query, tx.bind(sqlIds(ids)))) {
            totals.at(row[0].as<types::AccountId>()) = row[1].as<types::Amount>();
        }
        return totals;
    }

    std::optional<LedgerTrade> LedgerRepository::trade(Transaction& tx, types::TradeId id) {
        const auto rows = tx.exec(
            R"sql(
                SELECT t.buy_order_id, t.sell_order_id, b.user_id, s.user_id,
                       m.base_asset_id, m.quote_asset_id, t.price, t.quantity
                FROM trades t
                JOIN orders b ON b.id = t.buy_order_id
                JOIN orders s ON s.id = t.sell_order_id
                JOIN markets m ON m.id = t.market_id
                WHERE t.id = $1
            )sql",
            pqxx::params{id}
        );

        if (rows.empty()) {
            return std::nullopt;
        }

        const auto row = rows.one_row_ref();
        return LedgerTrade{
            row[0].as<types::OrderId>(),
            row[1].as<types::OrderId>(),
            row[2].as<types::UserId>(),
            row[3].as<types::UserId>(),
            row[4].as<types::AssetId>(),
            row[5].as<types::AssetId>(),
            row[6].as<types::Price>(),
            row[7].as<types::Quantity>()
        };
    }

    std::optional<LedgerTransfer> LedgerRepository::lockTransfer(
        Transaction& tx,
        types::FundTransferId id
    ) {
        const auto rows = tx.exec(
            "SELECT account_id, amount, direction, status FROM fund_transfers WHERE id = $1 FOR UPDATE",
            pqxx::params{id}
        );

        if (rows.empty()) {
            return std::nullopt;
        }

        const auto row = rows.one_row_ref();
        return LedgerTransfer{
            row[0].as<types::AccountId>(),
            row[1].as<types::Amount>(),
            row[2].as<types::TransferDirection>(),
            row[3].as<types::TransferStatus>()
        };
    }

    bool LedgerRepository::posted(Transaction& tx, const ledger::Source& source) {
        const auto [trade, transfer] = ids(source);
        return tx
            .exec(
                "SELECT EXISTS (SELECT 1 FROM ledger_transactions WHERE trade_id = $1 OR fund_transfer_id = $2)",
                pqxx::params{trade, transfer}
            )
            .one_row_ref()[0]
            .as<bool>();
    }

    std::optional<types::LedgerTransactionId> LedgerRepository::insertTransaction(
        Transaction& tx,
        types::LedgerTransactionType type,
        const ledger::Source& source
    ) {
        const auto [trade, transfer] = ids(source);
        const auto rows = tx.exec(
            "INSERT INTO ledger_transactions (type, trade_id, fund_transfer_id) "
            "VALUES ($1, $2, $3) ON CONFLICT DO NOTHING RETURNING id",
            pqxx::params{type, trade, transfer}
        );

        if (rows.empty()) {
            if (!posted(tx, source)) {
                throw std::logic_error("Ledger insert conflicted without a posted source");
            }
            return std::nullopt;
        }
        return rows.one_row_ref()[0].as<types::LedgerTransactionId>();
    }

    void LedgerRepository::insertEntries(
        Transaction& tx,
        types::LedgerTransactionId id,
        std::span<const ledger::Entry> entries
    ) {
        std::vector<std::int64_t> ids;
        std::vector<std::string> amounts;
        for (const auto& entry : entries) {
            ids.push_back(entry.accountId.value());
            amounts.push_back(conversion::Text<types::Amount>::format(entry.amount));
        }

        constexpr auto query = R"sql(
            INSERT INTO ledger_entries (transaction_id, account_id, balance_type, amount)
            SELECT $1, entry.account_id, 'POSTED', entry.amount
            FROM unnest($2::bigint[], $3::numeric[]) WITH ORDINALITY AS entry(account_id, amount, pos)
            ORDER BY entry.pos
        )sql";
        requireUpdated(tx.exec(query, tx.bind(id, ids, amounts)), entries.size());
    }

    void LedgerRepository::saveBalances(
        Transaction& tx,
        std::span<const std::pair<types::AccountId, types::Amount>> balances
    ) {
        std::vector<std::int64_t> ids;
        std::vector<std::string> amounts;
        for (const auto& [id, amount] : balances) {
            ids.push_back(id.value());
            amounts.push_back(conversion::Text<types::Amount>::format(amount));
        }

        constexpr auto query = R"sql(
            UPDATE accounts AS a
            SET balance = change.balance
            FROM unnest($1::bigint[], $2::numeric[]) AS change(id, balance)
            WHERE a.id = change.id
        )sql";
        requireUpdated(tx.exec(query, tx.bind(ids, amounts)), balances.size());
    }

    void LedgerRepository::saveReservations(
        Transaction& tx,
        std::span<const LedgerReservationUpdate> updates
    ) {
        if (updates.empty()) {
            return;
        }
        std::vector<std::int64_t> ids;
        std::vector<std::string> amounts;
        std::vector<std::string> statuses;
        for (const auto& update : updates) {
            ids.push_back(update.id.value());
            amounts.push_back(conversion::Text<types::Amount>::format(update.remaining));
            statuses.emplace_back(
                conversion::Text<types::ReservationStatus>::format(update.status)
            );
        }

        constexpr auto query = R"sql(
            UPDATE reservations AS r
            SET remaining_amount = change.remaining, status = change.status
            FROM unnest($1::bigint[], $2::numeric[], $3::text[]) AS change(id, remaining, status)
            WHERE r.id = change.id AND r.status = 'ACTIVE'
        )sql";
        requireUpdated(tx.exec(query, tx.bind(ids, amounts, statuses)), updates.size());
    }
}
