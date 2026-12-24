#include "arithmetic.hpp"

#include <algorithm>
#include <stdexcept>
#include <utility>

namespace exchange::types {
    #pragma region Quantity and cost
    namespace {
        Integer affordableRaw(const Amount& budget, const Price& price, const Quantity& step) {
            if (budget.value().isNegative()) {
                throw std::invalid_argument("Remaining budget cannot be negative");
            }

            if (!price.value().isPositive() || !step.value().isPositive()) {
                throw std::invalid_argument("Price and quantity step must be positive");
            }

            // Целочисленное деление даёт число полных шагов, которые можно оплатить.
            const Integer stepCost = price.value().raw() * step.value().raw();
            const Integer steps = budget.value().raw() * Decimal::factor() / stepCost;

            return steps * step.value().raw();
        }
    }

    Decimal assetUnit(int decimals) {
        if (
            decimals < 0 ||
            std::cmp_greater(decimals, Decimal::scale)
        ) {
            throw std::invalid_argument("Asset precision must be between 0 and 20");
        }

        const auto exponent = static_cast<unsigned>(Decimal::scale - decimals);

        return Decimal::fromRaw(boost::multiprecision::pow(Integer(10), exponent));
    }

    Amount notional(const Price& price, const Quantity& quantity) {
        if (
            !price.value().isPositive() ||
            quantity.value().isNegative()
        ) {
            throw std::invalid_argument("Expected positive price and non-negative quantity");
        }

        return Amount{price.value() * quantity.value()};
    }

    Quantity affordableQuantity(const Amount& budget, const Price& price, const Quantity& step) {
        return Quantity{ Decimal::fromRaw(affordableRaw(budget, price, step)) };
    }
    #pragma endregion Quantity and cost

    #pragma region Market validation
    MarketRules::MarketRules(
        Price tickSize,
        Quantity quantityStep,
        Quantity minQuantity,
        int baseDecimals,
        int quoteDecimals
    )
    : _tickSize(std::move(tickSize)),
        _quantityStep(std::move(quantityStep)),
        _minQuantity(std::move(minQuantity)),
        _quoteUnit(assetUnit(quoteDecimals))
    {
        const auto baseUnit = assetUnit(baseDecimals);

        if (
            !_tickSize.value().isPositive() ||
            !_quantityStep.value().isPositive()
        ) {
            throw std::invalid_argument("Tick size and quantity step must be positive");
        }

        if (!_quantityStep.value().isMultipleOf(baseUnit)) {
            throw std::invalid_argument("Quantity step exceeds base asset precision");
        }

        if (
            !_minQuantity.value().isPositive() ||
            !_minQuantity.value().isMultipleOf(_quantityStep.value())
        ) {
            throw std::invalid_argument("Minimum quantity must be a positive multiple of the step");
        }

        // Стоимость одного шага по цене в один тик должна быть кратна единице котируемого актива.
        const Integer cost = _tickSize.value().raw() * _quantityStep.value().raw();
        if (cost % (Decimal::factor() * _quoteUnit.raw()) != 0) {
            throw std::invalid_argument("Cost of one step at one tick exceeds quote asset precision");
        }
    }

    void MarketRules::validatePrice(const Price& price) const {
        if (
            !price.value().isPositive() ||
            !price.value().isMultipleOf(_tickSize.value())
        ) {
            throw std::invalid_argument("Price must be a positive multiple of the tick size");
        }
    }

    void MarketRules::validateOrderQuantity(const Quantity& quantity) const {
        if (
            quantity < _minQuantity ||
            !quantity.value().isMultipleOf(_quantityStep.value())
        ) {
            throw std::invalid_argument("Order quantity is below the minimum or off step");
        }
    }

    void MarketRules::validateFillQuantity(const Quantity& quantity) const {
        if (!quantity.value().isPositive() ||
            !quantity.value().isMultipleOf(_quantityStep.value())) {
            throw std::invalid_argument("Fill quantity must be positive and on step");
        }
    }

    void MarketRules::validateBudget(const Amount& budget) const {
        if (
            !budget.value().isPositive() ||
            !budget.value().isMultipleOf(_quoteUnit)
        ) {
            throw std::invalid_argument("Budget must be a positive multiple of the quote unit");
        }
    }
    #pragma endregion Market validation

    Quantity MarketRules::marketBuyQuantity(
        const Amount& budget,
        const Price& price,
        const Quantity& takerRemaining,
        const Quantity& makerRemaining
    ) const {
        validatePrice(price);

        if (!budget.value().isZero()) {
            validateBudget(budget);
        }

        for (const auto& remaining : { &takerRemaining, &makerRemaining }) {
            if (
                remaining->value().isNegative() ||
                !remaining->value().isMultipleOf(_quantityStep.value())
            ) {
                throw std::invalid_argument("Remaining quantity must be a non-negative multiple of the step");
            }
        }

        // Ограничиваем объём до преобразования в Decimal, иначе возможна ошибка переполнения.
        const auto& available = std::min(takerRemaining, makerRemaining);
        const Integer affordable = affordableRaw(budget, price, _quantityStep);

        return Quantity{Decimal::fromRaw(std::min(available.value().raw(), affordable))};
    }
}
