#include "reservation_repository.hpp"

#include "db/database.hpp"
#include "db/domain_sql.hpp"

#include <stdexcept>

namespace exchange::database {
    using namespace types;

    namespace {
        Reservation read(const pqxx::result& result) {
            const auto row = result.one_row();
            return {
                row["id"].as<ReservationId>(),
                row["account_id"].as<AccountId>(),
                row["order_id"].as<OrderId>(),
                row["amount"].as<Amount>(),
                row["remaining_amount"].as<Amount>(),
                row["status"].as<ReservationStatus>()
            };
        }

        Reservation update(
            Transaction& tx,
            const Reservation& locked,
            const Amount& left,
            ReservationStatus status
        ) {
            return read(tx.exec(
                R"sql(
                UPDATE reservations SET remaining_amount = $1, status = $2
                WHERE id = $3 AND account_id = $4 AND order_id = $5
                    AND status = 'ACTIVE' AND remaining_amount = $6
                RETURNING *
            )sql",
                pqxx::params{
                    left,
                    status,
                    locked.id,
                    locked.account,
                    locked.order,
                    locked.remaining
                }
            ));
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
        const auto account = tx.exec(
            "SELECT id FROM accounts WHERE user_id = $1 AND asset_id = $2 FOR UPDATE",
            pqxx::params{owner, asset}
        );
        if (account.empty()) {
            return std::nullopt;
        }
        const auto id = account.one_row()[0].as<AccountId>();
        // Новый снимок READ COMMITTED после ожидания конкурентного резерва.
        const auto available = tx.exec(
            R"sql(
                SELECT balance - COALESCE((
                    SELECT SUM(remaining_amount) FROM reservations
                    WHERE account_id = $1 AND status = 'ACTIVE'
                ), 0)
                FROM accounts WHERE id = $1
            )sql",
            pqxx::params{id}
        ).one_row()[0].as<Amount>();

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
        return read(tx.exec(
            R"sql(
            INSERT INTO reservations (account_id, order_id, amount, remaining_amount)
            VALUES ($1, $2, $3, $3) RETURNING *
        )sql",
            pqxx::params{account, order, amount}
        ));
    }

    Reservation ReservationRepository::lock(Transaction& tx, OrderId order) {
        return read(tx.exec(
            "SELECT * FROM reservations WHERE order_id = $1 FOR UPDATE",
            pqxx::params{order}
        ));
    }

    Reservation ReservationRepository::consume(
        Transaction& tx,
        const Reservation& locked,
        const Amount& spent,
        const Amount& left
    ) {
        if (!spent.value().isPositive() || left.value().isNegative() || spent > locked.remaining ||
            left > locked.remaining - spent) {
            throw std::invalid_argument("Invalid reservation consumption");
        }
        // Разница между лимитом и ценой maker сразу возвращается в доступный остаток.
        const auto status = left.value().isPositive()   ? ReservationStatus::Active
                            : spent == locked.remaining ? ReservationStatus::Consumed
                                                        : ReservationStatus::Released;
        return update(tx, locked, left, status);
    }

    Reservation ReservationRepository::release(Transaction& tx, const Reservation& locked) {
        return update(tx, locked, Amount{Decimal{}}, ReservationStatus::Released);
    }
}
