#pragma once

#include "value.hpp"

namespace exchange::types {
    // Минимальная единица актива равна 10^(-decimals), где decimals от 0 до 20.
    [[nodiscard]]
    Decimal assetUnit(int decimals);

    // Вычисляет стоимость без округления. Кратность цены тику и объёма шагу проверяет вызывающий код.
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
                int baseDecimals,
                int quoteDecimals
            );

            void validatePrice(const Price& price) const;

            // Минимальный объём проверяется только при приёме заявки.
            void validateOrderQuantity(const Quantity& quantity) const;

            void validateFillQuantity(const Quantity& quantity) const;

            // Начальный бюджет MARKET BUY должен быть положительным и кратным единице котируемого актива.
            void validateBudget(const Amount& budget) const;

            // Объём сделки по текущей цене ограничен остатками обеих заявок и бюджета.
            // Если денег не хватает на один шаг, возвращает ноль.
            [[nodiscard]]
            Quantity marketBuyQuantity(
                const Amount& budget,
                const Price& price,
                const Quantity& takerRemaining,
                const Quantity& makerRemaining
            ) const;
    };
}
