#include "decimal.hpp"

#include <stdexcept>
#include <utility>

namespace exchange::types {
    namespace {
        Integer parseDigits(std::string_view digits, std::size_t maxDigits) {
            if (
                digits.empty() ||
                digits.find_first_not_of("0123456789") != std::string_view::npos
            ) {
                throw std::invalid_argument("Expected decimal digits");
            }

            const auto first = digits.find_first_not_of('0');
            if (first == std::string_view::npos) {
                return 0;
            }

            digits.remove_prefix(first);
            if (digits.size() > maxDigits) {
                throw std::overflow_error("Decimal integer part exceeds 20 digits");
            }

            Integer result = 0;
            for (char digit : digits) {
                result *= 10;
                result += digit - '0';
            }

            return result;
        }

        Integer divideExact(const Integer& numerator, const Integer& denominator) {
            if (denominator == 0) {
                throw std::domain_error("Decimal division by zero");
            }

            if (numerator % denominator != 0) {
                throw std::domain_error("Decimal result requires rounding");
            }

            return numerator / denominator;
        }
    }

    const Integer Decimal::Factor = boost::multiprecision::pow(Integer(10), scale);
    const Integer Decimal::Limit = Factor * Factor;

    Decimal::Decimal(std::int64_t value) : _raw(value * Factor) {}

    #pragma region Conversions
    Decimal Decimal::fromString(std::string_view value) {
        const bool negative = value.starts_with('-');
        if (negative) {
            value.remove_prefix(1);
        }

        const auto dot = value.find('.');
        Integer raw = parseDigits(value.substr(0, dot), scale) * Factor;

        if (dot != std::string_view::npos) {
            const auto digits = value.substr(dot + 1);
            if (digits.size() > scale) {
                throw std::invalid_argument("Decimal exceeds 20 fractional digits");
            }

            Integer fraction = parseDigits(digits, scale);
            for (auto i = digits.size(); i < scale; ++i) {
                fraction *= 10;
            }
            raw += fraction;
        }

        if (negative) {
            raw = -raw;
        }

        return fromRaw(std::move(raw));
    }

    Decimal Decimal::fromRaw(Integer value) {
        if (abs(value) >= Limit) {
            throw std::overflow_error("Decimal exceeds NUMERIC(40,20)");
        }

        Decimal result;
        result._raw = std::move(value);

        return result;
    }

    std::string Decimal::toString() const {
        const Integer magnitude = abs(_raw);
        std::string digits = magnitude.str();
        if (digits.size() <= scale) {
            digits.insert(0, scale + 1 - digits.size(), '0');
        }

        digits.insert(digits.size() - scale, 1, '.');
        digits.erase(digits.find_last_not_of('0') + 1);

        if (digits.back() == '.') {
            digits.pop_back();
        }

        if (isNegative()) {
            digits.insert(0, 1, '-');
        }

        return digits;
    }

    const Integer& Decimal::raw() const noexcept {
        return _raw;
    }
    #pragma endregion Conversions

    #pragma region Predicates
    bool Decimal::isZero() const noexcept {
        return _raw == 0;
    }

    bool Decimal::isPositive() const noexcept {
        return _raw > 0;
    }

    bool Decimal::isNegative() const noexcept {
        return _raw < 0;
    }

    bool Decimal::isMultipleOf(const Decimal& step) const {
        if (!step.isPositive()) {
            throw std::invalid_argument("Decimal step must be positive");
        }

        return _raw % step._raw == 0;
    }
    #pragma endregion Predicates

    #pragma region Operators
    Decimal Decimal::operator-() const {
        return fromRaw(-_raw);
    }

    Decimal& Decimal::operator+=(const Decimal& other) {
        return *this = fromRaw(_raw + other._raw);
    }

    Decimal& Decimal::operator-=(const Decimal& other) {
        return *this = fromRaw(_raw - other._raw);
    }

    Decimal& Decimal::operator*=(const Decimal& other) {
        return *this = fromRaw(divideExact(_raw * other._raw, Factor));
    }

    Decimal& Decimal::operator/=(const Decimal& other) {
        return *this = fromRaw(divideExact(_raw * Factor, other._raw));
    }

    Decimal operator+(Decimal lhs, const Decimal& rhs) {
        lhs += rhs;
        return lhs;
    }

    Decimal operator-(Decimal lhs, const Decimal& rhs) {
        lhs -= rhs;
        return lhs;
    }

    Decimal operator*(Decimal lhs, const Decimal& rhs) {
        lhs *= rhs;
        return lhs;
    }

    Decimal operator/(Decimal lhs, const Decimal& rhs) {
        lhs /= rhs;
        return lhs;
    }

    bool Decimal::operator==(const Decimal& other) const = default;

    std::strong_ordering Decimal::operator<=>(const Decimal& other) const {
        return _raw.compare(other._raw) <=> 0;
    }
    #pragma endregion Operators
}
