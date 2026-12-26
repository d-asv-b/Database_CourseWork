#pragma once

#include "db/reservation_repository.hpp"
#include "oms/order.hpp"

#include <expected>

namespace exchange::database {
    struct OrderMarket;
}

namespace exchange::oms {
    struct AcceptedOrder {
            Order order;
            database::Reservation reservation;
            types::MarketRules rules;
    };

    enum class AdmissionError {
        MarketNotFound,
        InvalidOrder,
        PendingOrder,
        AccountBlocked,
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

            [[nodiscard]]
            static std::expected<AcceptedOrder, AdmissionError> acceptForPlacement(
                database::Transaction& tx,
                const PlaceOrder& command
            );

        private:
            static std::expected<AcceptedOrder, AdmissionError> reserve(
                database::Transaction& tx,
                const PlaceOrder& command,
                const database::OrderMarket& market
            );
    };
}
