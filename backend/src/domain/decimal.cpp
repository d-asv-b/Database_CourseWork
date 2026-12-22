#include "domain/decimal.hpp"

#include <algorithm>
#include <stdexcept>
#include <utility>

namespace exchange::domain {
namespace {

constexpr unsigned integer_digits = 20;

Decimal::Raw power_of_ten(unsigned exponent) {
    Decimal::Raw result = 1;
    for (unsigned i = 0; i < exponent; ++i) {
        result *= 10;
    }
    return result;
}

Decimal exact_quotient(const Decimal::Raw& numerator, const Decimal::Raw& denominator) {
    if (denominator == 0) {
        throw std::domain_error("Decimal division by zero");
    }
    if (numerator % denominator != 0) {
        throw std::domain_error("Decimal result exceeds scale 20");
    }
    return Decimal::from_raw(numerator / denominator);
}

}

Decimal::Decimal(Raw raw) : raw_(std::move(raw)) {}

const Decimal::Raw& Decimal::scale() {
    static const Raw value = power_of_ten(fractional_digits);
    return value;
}

Decimal Decimal::from_raw(Raw raw) {
    static const Raw limit = power_of_ten(integer_digits + fractional_digits);
    if (raw <= -limit || raw >= limit) {
        throw std::overflow_error("Decimal is outside NUMERIC(40,20) range");
    }
    return Decimal(std::move(raw));
}

Decimal Decimal::parse(std::string_view text) {
    const bool negative = text.starts_with('-');
    if (negative) {
        text.remove_prefix(1);
    }

    const auto point = text.find('.');
    auto whole = text.substr(0, point);
    const auto fraction = point == std::string_view::npos
        ? std::string_view{} : text.substr(point + 1);
    const auto is_digit = [](char c) { return c >= '0' && c <= '9'; };
    if (whole.empty() || (point != std::string_view::npos && fraction.empty())
        || !std::ranges::all_of(whole, is_digit) || !std::ranges::all_of(fraction, is_digit)) {
        throw std::invalid_argument("Expected a decimal string");
    }
    if (fraction.size() > fractional_digits) {
        throw std::invalid_argument("Decimal has more than 20 fractional digits");
    }

    whole.remove_prefix(std::min(whole.find_first_not_of('0'), whole.size()));
    if (whole.size() > integer_digits) {
        throw std::overflow_error("Decimal is outside NUMERIC(40,20) range");
    }

    Raw raw = 0;
    for (char digit : whole) {
        raw *= 10;
        raw += digit - '0';
    }
    for (char digit : fraction) {
        raw *= 10;
        raw += digit - '0';
    }
    raw *= power_of_ten(fractional_digits - static_cast<unsigned>(fraction.size()));
    if (negative) {
        raw = -raw;
    }
    return from_raw(std::move(raw));
}

std::string Decimal::to_string() const {
    const bool negative = raw_ < 0;
    const Raw magnitude = negative ? -raw_ : raw_;
    std::string digits = magnitude.str();
    if (digits.size() <= fractional_digits) {
        digits.insert(0, fractional_digits + 1 - digits.size(), '0');
    }

    const auto point = digits.size() - fractional_digits;
    while (digits.size() > point && digits.back() == '0') {
        digits.pop_back();
    }
    if (digits.size() > point) {
        digits.insert(point, 1, '.');
    }
    if (negative) {
        digits.insert(0, 1, '-');
    }
    return digits;
}

std::strong_ordering Decimal::operator<=>(const Decimal& other) const {
    return raw_.compare(other.raw_) <=> 0;
}

Decimal Decimal::operator+(const Decimal& other) const {
    return from_raw(raw_ + other.raw_);
}

Decimal Decimal::operator-(const Decimal& other) const {
    return from_raw(raw_ - other.raw_);
}

Decimal Decimal::multiply_exact(const Decimal& other) const {
    return exact_quotient(raw_ * other.raw_, scale());
}

Decimal Decimal::divide_exact(const Decimal& other) const {
    return exact_quotient(raw_ * scale(), other.raw_);
}

AssetPrecision::AssetPrecision(int decimal_places) {
    if (decimal_places < 0 || decimal_places > static_cast<int>(Decimal::fractional_digits)) {
        throw std::invalid_argument("Asset precision must be in [0, 20]");
    }
    unit_raw_ = power_of_ten(Decimal::fractional_digits - static_cast<unsigned>(decimal_places));
}

void AssetPrecision::validate(const Decimal& value) const {
    if (value.raw() % unit_raw_ != 0) {
        throw std::invalid_argument("Value is not on an asset unit");
    }
}

}
