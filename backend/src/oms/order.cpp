#include "order.hpp"

#include <stdexcept>

namespace exchange::oms {
    void validateOrderShape(const PlaceOrder& command) {
        using types::OrderSide;
        using types::OrderType;

        if (command.side != OrderSide::Buy && command.side != OrderSide::Sell) {
            throw std::invalid_argument("Invalid order side");
        }
        if (!command.quantity.value().isPositive()) {
            throw std::invalid_argument("Order quantity must be positive");
        }

        switch (command.type) {
            case OrderType::Limit:
                if (!command.price || !command.price->value().isPositive() ||
                    command.maxQuoteAmount) {
                    throw std::invalid_argument("LIMIT requires a positive price and no budget");
                }
                return;
            case OrderType::Market:
                if (command.price) {
                    throw std::invalid_argument("MARKET cannot specify a price");
                }
                if (command.side == OrderSide::Buy) {
                    if (!command.maxQuoteAmount || !command.maxQuoteAmount->value().isPositive()) {
                        throw std::invalid_argument("MARKET BUY requires a positive budget");
                    }
                }
                else if (command.maxQuoteAmount) {
                    throw std::invalid_argument("MARKET SELL cannot specify a budget");
                }
                return;
        }
        throw std::invalid_argument("Invalid order type");
    }

    void validateOrderAdmission(
        const PlaceOrder& command,
        types::MarketStatus marketStatus,
        const types::MarketRules& rules
    ) {
        validateOrderShape(command);
        if (marketStatus != types::MarketStatus::Active) {
            throw std::domain_error("Market is inactive");
        }
        rules.validateOrderQuantity(command.quantity);
        if (command.price) {
            rules.validatePrice(*command.price);
            if (command.side == types::OrderSide::Buy) {
                // Проверяем, что начальный резерв LIMIT BUY представим в NUMERIC(40, 20).
                (void)types::notional(*command.price, command.quantity);
            }
        }
        if (command.maxQuoteAmount) {
            rules.validateBudget(*command.maxQuoteAmount);
        }
    }

    types::Quantity Order::remaining() const {
        return quantity - progress.filledQuantity;
    }

    bool Order::isActive() const {
        return progress.status == types::OrderStatus::Open ||
               progress.status == types::OrderStatus::PartiallyFilled;
    }

    OrderProgress
    Order::afterFill(const types::Quantity& amount, const types::MarketRules& rules) const {
        if (!isActive()) {
            throw std::domain_error("Only an active order can be filled");
        }
        rules.validateFillQuantity(amount);
        if (amount > remaining()) {
            throw std::invalid_argument("Fill exceeds the order remainder");
        }

        const auto filled = progress.filledQuantity + amount;
        if (filled == quantity) {
            return {types::OrderStatus::Filled, filled, false};
        }
        return {types::OrderStatus::PartiallyFilled, filled, progress.matchingPending};
    }

    OrderProgress Order::afterCancel() const {
        if (!isActive()) {
            throw std::domain_error("Only an active order can be canceled");
        }
        return {types::OrderStatus::Canceled, progress.filledQuantity, false};
    }

    OrderProgress Order::afterRest() const {
        if (!isActive() || !progress.matchingPending || type != types::OrderType::Limit) {
            throw std::domain_error("Only a pending LIMIT order can rest in the book");
        }
        return {progress.status, progress.filledQuantity, false};
    }
}
