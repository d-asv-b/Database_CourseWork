#include "ledger_repository.hpp"

#include "db/database.hpp"
#include "db/domain_sql.hpp"

#include <stdexcept>
#include <variant>

namespace exchange::database {
    namespace {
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

        void requireUpdated(const pqxx::result& result) {
            if (result.affected_rows() != 1) {
                throw std::logic_error("Ledger could not update the locked row");
            }
        }
    }

    std::optional<LedgerAccount> LedgerRepository::lockAccount(
        Transaction& tx,
        types::AccountId id
    ) {
        const auto rows = tx.exec(
            R"sql(
                SELECT a.asset_id, a.user_id, a.balance, s.decimals
                FROM accounts a
                JOIN assets s ON s.id = a.asset_id
                WHERE a.id = $1
                FOR UPDATE OF a
            )sql",
            pqxx::params{id}
        );

        if (rows.empty()) {
            return std::nullopt;
        }

        const auto row = rows.one_row_ref();
        return LedgerAccount{
            row[0].as<types::AssetId>(),
            row[1].as<std::optional<types::UserId>>(),
            row[2].as<types::Amount>(),
            row[3].as<int>()
        };
    }

    std::optional<LedgerReservation> LedgerRepository::lockReservation(
        Transaction& tx,
        types::ReservationId id,
        types::AccountId account
    ) {
        const auto rows = tx.exec(
            "SELECT account_id, order_id, remaining_amount, status FROM reservations "
            "WHERE id = $1 AND account_id = $2 FOR UPDATE",
            pqxx::params{id, account}
        );

        if (rows.empty()) {
            return std::nullopt;
        }

        const auto row = rows.one_row_ref();
        return LedgerReservation{
            row[0].as<types::AccountId>(),
            row[1].as<types::OrderId>(),
            row[2].as<types::Amount>(),
            row[3].as<types::ReservationStatus>()
        };
    }

    types::Amount LedgerRepository::reserved(Transaction& tx, types::AccountId id) {
        return tx
            .exec(
                "SELECT COALESCE(SUM(remaining_amount), 0) FROM reservations "
                "WHERE account_id = $1 AND status = 'ACTIVE'",
                pqxx::params{id}
            )
            .one_row_ref()[0]
            .as<types::Amount>();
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

    void LedgerRepository::insertEntry(
        Transaction& tx,
        types::LedgerTransactionId id,
        const ledger::Entry& entry
    ) {
        tx.exec(
            "INSERT INTO ledger_entries (transaction_id, account_id, balance_type, amount) "
            "VALUES ($1, $2, 'POSTED', $3)",
            pqxx::params{id, entry.accountId, entry.amount}
        );
    }

    void LedgerRepository::saveBalance(
        Transaction& tx,
        types::AccountId id,
        const types::Amount& balance
    ) {
        requireUpdated(
            tx.exec("UPDATE accounts SET balance = $2 WHERE id = $1", pqxx::params{id, balance})
        );
    }

    void LedgerRepository::saveReservation(
        Transaction& tx,
        const ledger::ReservationUse& use,
        types::ReservationStatus status
    ) {
        requireUpdated(tx.exec(
            "UPDATE reservations SET remaining_amount = $2, status = $3 WHERE id = $1 AND status = 'ACTIVE'",
            pqxx::params{use.id, use.remaining, status}
        ));
    }
}
