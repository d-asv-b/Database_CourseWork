#pragma once

#include "domain/arithmetic.hpp"
#include "domain/enums.hpp"
#include "domain/id.hpp"
#include "domain/value.hpp"

#include <optional>
#include <string>

namespace exchange::oms {
    struct PlaceOrder {
            types::UserId userId;
            types::MarketId marketId;
            types::OrderSide side;
            types::OrderType type;
            types::Quantity quantity;
            std::optional<types::Price> price;
            std::optional<types::Amount> maxQuoteAmount;
            std::optional<std::string> requestKey{};
    };

    void validateOrderShape(const PlaceOrder& command);
    void validateOrderAdmission(
        const PlaceOrder& command,
        types::MarketStatus marketStatus,
        const types::MarketRules& rules
    );

    enum class CancelError {
        NotFound,
        NotOwner,
        InvalidOrderState
    };

    struct OrderProgress {
            types::OrderStatus status;
            types::Quantity filledQuantity;
            bool matchingPending;
    };

    struct Order {
            types::OrderId id;
            types::UserId userId;
            types::MarketId marketId;
            types::OrderSide side;
            types::OrderType type;
            types::Quantity quantity;
            std::optional<types::Price> price;
            types::Timestamp createdAt;
            std::optional<types::Timestamp> updatedAt;
            OrderProgress progress;

            [[nodiscard]]
            types::Quantity remaining() const;
            [[nodiscard]]
            bool isActive() const;
            [[nodiscard]]
            OrderProgress
            afterFill(const types::Quantity& amount, const types::MarketRules& rules) const;
            [[nodiscard]]
            OrderProgress afterCancel() const;
            [[nodiscard]]
            OrderProgress afterRest() const;
    };
}
