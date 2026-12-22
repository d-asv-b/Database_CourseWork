#pragma once

#include "domain/text.hpp"

namespace exchange::database {

// Read the field as text and validate user-provided text before binding a SQL cast.
template <typename T>
T from_sql(std::string_view text) {
    return domain::parse_text<T>(text);
}

template <domain::AssetValue T>
T from_sql(std::string_view text, const domain::AssetPrecision& precision) {
    return domain::parse_text<T>(text, precision);
}

template <typename T>
std::string to_sql(const T& value) {
    return domain::format_text(value);
}

template <domain::AssetValue T>
std::string to_sql(const T& value, const domain::AssetPrecision& precision) {
    return domain::format_text(value, precision);
}

}
