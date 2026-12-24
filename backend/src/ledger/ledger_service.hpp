#pragma once

#include "ledger/posting.hpp"

#include <expected>
#include <span>

namespace exchange::database {
    class Transaction;
}

namespace exchange::ledger {
    class LedgerService {
        public:
            // Ошибка проверки не меняет данные. Исключение SQL или вызывающего кода
            // должно выйти из обработчика, чтобы Database откатила транзакцию.
            // OMS передаёт расходы и новые остатки обоих резервов сделки.
            [[nodiscard]]
            static std::expected<types::LedgerTransactionId, PostingError> post(
                database::Transaction& tx,
                const Source& source,
                std::span<const Entry> entries,
                std::span<const ReservationUse> reservations = {}
            );
    };
}
