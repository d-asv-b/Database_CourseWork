#pragma once

#include "domain/enums.hpp"
#include "domain/id.hpp"
#include "domain/value.hpp"

#include <array>
#include <optional>

namespace exchange::oms {
    class AdmissionService;
}

namespace exchange::database {
    class Transaction;

    struct Reservation {
            types::ReservationId id;
            types::AccountId account;
            types::OrderId order;
            types::Amount amount;
            types::Amount remaining;
            types::ReservationStatus status;
    };

    class ReservationRepository {
        private:
            friend class oms::AdmissionService;
            // Отсутствующий расходный счёт имеет нулевой доступный остаток.
            [[nodiscard]]
            static std::optional<types::AccountId> lockFundedAccount(
                Transaction& tx,
                types::UserId owner,
                types::AssetId asset,
                const types::Amount& required
            );

            [[nodiscard]]
            static Reservation create(
                Transaction& tx,
                types::AccountId account,
                types::OrderId order,
                const types::Amount& amount
            );

        public:
            // OMS держит блокировку ордера. Ledger блокирует резерв после счетов.
            [[nodiscard]]
            static Reservation readForOrder(Transaction& tx, types::OrderId order);

            [[nodiscard]]
            static std::array<Reservation, 2> readPair(
                Transaction& tx,
                types::OrderId buy,
                types::OrderId sell
            );

            // OMS предварительно блокирует рынок, ордера и счета по возрастанию ID.
            [[nodiscard]]
            static Reservation lock(Transaction& tx, types::OrderId order);

            [[nodiscard]]
            static Reservation consume(
                Transaction& tx,
                const Reservation& locked,
                const types::Amount& spent,
                const types::Amount& left
            );

            [[nodiscard]]
            static Reservation release(Transaction& tx, const Reservation& locked);
    };
}
