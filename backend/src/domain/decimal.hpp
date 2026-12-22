#pragma once

#include <boost/multiprecision/cpp_int.hpp>

#include <compare>
#include <string>
#include <string_view>

namespace exchange::domain {

class Decimal {
public:
    using Raw = boost::multiprecision::cpp_int;
    static constexpr unsigned fractional_digits = 20;

    Decimal() = default;

    static const Raw& scale();
    static Decimal from_raw(Raw raw);
    static Decimal parse(std::string_view text);

    const Raw& raw() const { return raw_; }
    std::string to_string() const;

    bool operator==(const Decimal&) const = default;
    std::strong_ordering operator<=>(const Decimal& other) const;
    Decimal operator+(const Decimal& other) const;
    Decimal operator-(const Decimal& other) const;

    // Reject results that require rounding at scale 20.
    Decimal multiply_exact(const Decimal& other) const;
    Decimal divide_exact(const Decimal& other) const;

private:
    explicit Decimal(Raw raw);

    Raw raw_{0};
};

class AssetPrecision {
public:
    explicit AssetPrecision(int decimal_places);

    const Decimal::Raw& unit_raw() const { return unit_raw_; }
    void validate(const Decimal& value) const;

private:
    Decimal::Raw unit_raw_;
};

}
