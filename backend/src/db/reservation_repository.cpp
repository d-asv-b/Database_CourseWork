#include "reservation_repository.hpp"

#include "db/database.hpp"
#include "db/domain_sql.hpp"

#include <stdexcept>

namespace exchange::database {
    using namespace types;

    namespace {
        Reservation read(const pqxx::row_ref& row) {
            return {
                row["id"].as<ReservationId>(),
                row["account_id"].as<AccountId>(),
                row["order_id"].as<OrderId>(),
                row["amount"].as<Amount>(),
                row["remaining_amount"].as<Amount>(),
                row["status"].as<ReservationStatus>()
            };
        }

        Reservation read(const pqxx::result& result) {
            return read(result.one_row_ref());
        }

        Reservation update(
            Transaction& tx,
            const Reservation& locked,
            const Amount& left,
            ReservationStatus status
        ) {
            static constexpr auto query = R"sql(
                UPDATE reservations
                SET remaining_amount = $1, status = $2
                WHERE id = $3 AND account_id = $4 AND order_id = $5
                    AND status = 'ACTIVE' AND remaining_amount = $6
                RETURNING *
            )sql";

            const pqxx::params params{
                left,
                status,
                locked.id,
                locked.account,
                locked.order,
                locked.remaining,
            };
            return read(tx.exec(query, params));
        }

        ReservationStatus determineReservationStatus(
            const Amount& remaining,
            const Amount& spent,
            const Amount& left
        ) {
            if (left.value().isPositive()) {
                return ReservationStatus::Active;
            }

            if (spent == remaining) {
                return ReservationStatus::Consumed;
            }

            return ReservationStatus::Released;
        }
    }

    std::optional<AccountId> ReservationRepository::lockFundedAccount(
        Transaction& tx,
        UserId owner,
        AssetId asset,
        const Amount& required
    ) {
        if (!required.value().isPositive()) {
            throw std::invalid_argument("Reserve must be positive");
        }

        static constexpr auto lockQuery = R"sql(
            SELECT id FROM accounts
            WHERE user_id = $1 AND asset_id = $2
            FOR UPDATE
        )sql";
        const auto account = tx.exec(lockQuery, pqxx::params{owner, asset});
        if (account.empty()) {
            return std::nullopt;
        }

        // Новый снимок READ COMMITTED после ожидания конкурентного резерва.
        static constexpr auto availableQuery = R"sql(
            SELECT balance - COALESCE((
                SELECT SUM(remaining_amount) FROM reservations
                WHERE account_id = $1 AND status = 'ACTIVE'
            ), 0)
            FROM accounts WHERE id = $1
        )sql";
        const auto id = account.one_row()[0].as<AccountId>();
        const auto result = tx.exec(availableQuery, pqxx::params{id});
        const auto available = result.one_row()[0].as<Amount>();

        if (available < required) {
            return std::nullopt;
        }

        return id;
    }

    Reservation ReservationRepository::create(
        Transaction& tx,
        AccountId account,
        OrderId order,
        const Amount& amount
    ) {
        static constexpr auto query = R"sql(
            INSERT INTO reservations (account_id, order_id, amount, remaining_amount)
            VALUES ($1, $2, $3, $3)
            RETURNING *
        )sql";

        return read(tx.exec(query, pqxx::params{account, order, amount}));
    }

    Reservation ReservationRepository::readForOrder(Transaction& tx, OrderId order) {
        return read(tx.exec("SELECT * FROM reservations WHERE order_id = $1", pqxx::params{order}));
    }

    std::array<Reservation, 2> ReservationRepository::readPair(
        Transaction& tx,
        OrderId buy,
        OrderId sell
    ) {
        constexpr auto query = "SELECT * FROM reservations WHERE order_id IN ($1, $2)";
        const auto rows = tx.exec(query, pqxx::params{buy, sell});
        if (rows.size() != 2) {
            throw std::logic_error("Expected reservations for both locked orders");
        }
        auto first = read(rows[0]);
        auto second = read(rows[1]);
        if (first.order == buy) {
            return {first, second};
        }
        return {second, first};
    }

    Reservation ReservationRepository::lock(Transaction& tx, OrderId order) {
        static constexpr auto query = "SELECT * FROM reservations WHERE order_id = $1 FOR UPDATE";
        return read(tx.exec(query, pqxx::params{order}));
    }

    Reservation ReservationRepository::consume(
        Transaction& tx,
        const Reservation& locked,
        const Amount& spent,
        const Amount& left
    ) {
        const bool invalidSpend = !spent.value().isPositive() || spent > locked.remaining;
        if (invalidSpend) {
            throw std::invalid_argument("Invalid reservation consumption");
        }

        const bool invalidRemainder = left.value().isNegative() || left > locked.remaining - spent;
        if (invalidRemainder) {
            throw std::invalid_argument("Invalid reservation consumption");
        }

        // Разница между лимитом и ценой maker сразу возвращается в доступный остаток.
        const auto status = determineReservationStatus(locked.remaining, spent, left);
        return update(tx, locked, left, status);
    }

    Reservation ReservationRepository::release(Transaction& tx, const Reservation& locked) {
        return update(tx, locked, Amount{Decimal{}}, ReservationStatus::Released);
    }
}
