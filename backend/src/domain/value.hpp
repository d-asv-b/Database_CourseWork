#pragma once

#include "decimal.hpp"

#include <chrono>
#include <utility>

namespace exchange::types {
    template<typename Tag>
    class Value {
        private:
            Decimal _value;

        public:
            explicit Value(Decimal value)
                : _value(std::move(value)) {}

            [[nodiscard]]
            const Decimal& value() const noexcept {
                return _value;
            }

            Value& operator+=(const Value& other) {
                _value += other._value;
                return *this;
            }

            Value& operator-=(const Value& other) {
                _value -= other._value;
                return *this;
            }

            friend Value operator+(Value lhs, const Value& rhs) {
                lhs += rhs;
                return lhs;
            }

            friend Value operator-(Value lhs, const Value& rhs) {
                lhs -= rhs;
                return lhs;
            }

            auto operator<=>(const Value&) const = default;
    };

    using Price = Value<struct PriceTag>;
    using Quantity = Value<struct QuantityTag>;
    using Amount = Value<struct AmountTag>;

    using Timestamp = std::chrono::sys_time<std::chrono::microseconds>;
}
