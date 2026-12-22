#pragma once

#include "domain/types.hpp"

namespace exchange::domain {

class MarketRules {
public:
    MarketRules(const AssetPrecision& base_precision, AssetPrecision quote_precision,
                Price tick_size, Quantity quantity_step, Quantity min_quantity);

    void validate_price(const Price& price) const;
    void validate_order_quantity(const Quantity& quantity) const;

    Amount notional(const Price& price, const Quantity& quantity) const;
    Quantity affordable_quantity(const Amount& remaining_budget, const Price& price,
                                 const Quantity& taker_remaining, const Quantity& maker_remaining) const;

private:
    void validate_step_quantity(const Quantity& quantity) const;

    AssetPrecision quote_precision_;
    Price tick_size_;
    Quantity quantity_step_;
    Quantity min_quantity_;
};

}
