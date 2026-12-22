#pragma once

#include "value.hpp"

namespace exchange::types {
    // Минимальная единица актива
    [[nodiscard]]
    Decimal assetUnit(int decimals);

    // Точная стоимость сделки.
    // Цена и объём должны быть кратны тику и шагу соответственно.
    [[nodiscard]]
    Amount notional(const Price& price, const Quantity& quantity);

    // Вычисляем максимальный доступный объём, кратный шагу количества.
    // Остаток бюджета может быть нулевым.
    [[nodiscard]]
    Quantity affordableQuantity(const Amount& budget, const Price& price, const Quantity& step);

    class MarketRules {
        private:
            Price _tickSize;
            Quantity _quantityStep;
            Quantity _minQuantity;
            Decimal _quoteUnit;

        public:
            MarketRules(
                Price tickSize,
                Quantity quantityStep,
                Quantity minQuantity,
                int baseDecimals,int quoteDecimals
            );

            void validatePrice(const Price& price) const;
            void validateOrderQuantity(const Quantity& quantity) const;
            void validateBudget(const Amount& budget) const;

            [[nodiscard]]
            Quantity marketBuyQuantity(
                const Amount& budget,
                const Price& price,
                const Quantity& takerRemaining,
                const Quantity& makerRemaining
            ) const;
    };
}
