#pragma once

#include <compare>
#include <concepts>
#include <cstddef>
#include <cstdint>
#include <string>
#include <string_view>

#include <boost/multiprecision/cpp_int.hpp>

namespace exchange::types {
    using Integer = boost::multiprecision::cpp_int;

    // Значение равно _raw / 10^20. Для NUMERIC(40,20) требуется |_raw| < 10^40.
    class Decimal {
        private:
            static const Integer Factor;
            static const Integer Limit;

            Integer _raw = 0;

        public:
            static constexpr std::size_t scale = 20;

            [[nodiscard]]
            static const Integer& factor() noexcept {
                return Factor;
            }

            Decimal() = default;
            explicit Decimal(std::int64_t value);
            template<std::floating_point T>
            Decimal(T) = delete;

            [[nodiscard]]
            static Decimal fromString(std::string_view value);

            [[nodiscard]]
            static Decimal fromRaw(Integer value);

            [[nodiscard]]
            std::string toString() const;

            [[nodiscard]]
            const Integer& raw() const noexcept;

            #pragma region Predicates
            [[nodiscard]]
            bool isZero() const noexcept;

            [[nodiscard]]
            bool isPositive() const noexcept;

            [[nodiscard]]
            bool isNegative() const noexcept;

            // Проверяет, делится ли значение на положительный шаг без остатка.
            [[nodiscard]]
            bool isMultipleOf(const Decimal& step) const;
            #pragma endregion Predicates

            #pragma region Operators
            Decimal operator-() const;

            Decimal& operator+=(const Decimal& other);
            Decimal& operator-=(const Decimal& other);

            // При потере точности умножение и деление выбрасывают std::domain_error.
            Decimal& operator*=(const Decimal& other);
            Decimal& operator/=(const Decimal& other);

            friend Decimal operator+(Decimal lhs, const Decimal& rhs);
            friend Decimal operator-(Decimal lhs, const Decimal& rhs);
            friend Decimal operator*(Decimal lhs, const Decimal& rhs);
            friend Decimal operator/(Decimal lhs, const Decimal& rhs);

            bool operator==(const Decimal& other) const;
            std::strong_ordering operator<=>(const Decimal& other) const;
            #pragma endregion Operators
    };
}
