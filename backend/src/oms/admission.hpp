#pragma once

#include "db/reservation_repository.hpp"
#include "oms/order.hpp"

#include <expected>

namespace exchange::oms {
    struct AcceptedOrder {
            Order order;
            database::Reservation reservation;
    };

    enum class AdmissionError {
        InsufficientFunds
    };

    // Вызывающий код фиксирует транзакцию после успешного приёма.
    class AdmissionService {
        public:
            [[nodiscard]]
            static std::expected<AcceptedOrder, AdmissionError> accept(
                database::Transaction& tx,
                const PlaceOrder& command
            );
    };
}
