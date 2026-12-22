#include "domain/market_rules.hpp"

#include <algorithm>
#include <stdexcept>
#include <utility>

namespace exchange::domain {

MarketRules::MarketRules(const AssetPrecision& base_precision, AssetPrecision quote_precision,
                         Price tick_size, Quantity quantity_step, Quantity min_quantity)
    : quote_precision_(std::move(quote_precision)),
      tick_size_(std::move(tick_size)),
      quantity_step_(std::move(quantity_step)),
      min_quantity_(std::move(min_quantity)) {
    const auto& step = quantity_step_.value().raw();
    if (step == 0 || min_quantity_.value().raw() == 0) {
        throw std::invalid_argument("Quantity step and minimum must be positive");
    }
    base_precision.validate(quantity_step_.value());
    validate_step_quantity(min_quantity_);

    const Decimal::Raw quote_unit = Decimal::scale() * quote_precision_.unit_raw();
    if ((tick_size_.value().raw() * step) % quote_unit != 0) {
        throw std::invalid_argument("Tick times quantity step must be a whole quote unit");
    }
}

void MarketRules::validate_price(const Price& price) const {
    if (price.value().raw() % tick_size_.value().raw() != 0) {
        throw std::invalid_argument("Price is not a multiple of the tick size");
    }
}

void MarketRules::validate_order_quantity(const Quantity& quantity) const {
    if (quantity < min_quantity_) {
        throw std::invalid_argument("Order quantity is below the market minimum");
    }
    validate_step_quantity(quantity);
}

void MarketRules::validate_step_quantity(const Quantity& quantity) const {
    if (quantity.value().raw() % quantity_step_.value().raw() != 0) {
        throw std::invalid_argument("Quantity is not a multiple of the quantity step");
    }
}

Amount MarketRules::notional(const Price& price, const Quantity& quantity) const {
    validate_price(price);
    validate_step_quantity(quantity);

    // Market construction guarantees both scale and quote-unit divisibility.
    return Amount(price.value().multiply_exact(quantity.value()));
}

Quantity MarketRules::affordable_quantity(const Amount& remaining_budget, const Price& price,
                                          const Quantity& taker_remaining, const Quantity& maker_remaining) const {
    const auto& budget = remaining_budget.value();
    if (budget.raw() < 0) {
        throw std::invalid_argument("Remaining budget must be nonnegative");
    }
    quote_precision_.validate(budget);
    validate_price(price);
    validate_step_quantity(taker_remaining);
    validate_step_quantity(maker_remaining);

    const auto& step = quantity_step_.value().raw();
    const Decimal::Raw step_cost = price.value().raw() * step;
    // All operands are nonnegative, so integer division floors to whole steps.
    const Decimal::Raw steps = budget.raw() * Decimal::scale() / step_cost;
    const Decimal::Raw affordable = steps * step;
    const auto& order_limit = std::min(taker_remaining, maker_remaining);

    // The intermediate affordable quantity can exceed the Decimal range.
    if (affordable >= order_limit.value().raw()) {
        return order_limit;
    }
    return Quantity(Decimal::from_raw(affordable));
}

}
