#pragma once

#include "domain/text.hpp"

#include <json/value.h>

namespace exchange::server {
namespace detail {

inline std::string_view domain_string(const Json::Value& value) {
    const char* begin = nullptr;
    const char* end = nullptr;
    if (!value.getString(&begin, &end)) {
        throw std::invalid_argument("Expected a JSON string for the domain value");
    }
    return {begin, end};
}

}

template <typename T>
T from_json(const Json::Value& value) {
    return domain::parse_text<T>(detail::domain_string(value));
}

template <domain::AssetValue T>
T from_json(const Json::Value& value, const domain::AssetPrecision& precision) {
    return domain::parse_text<T>(detail::domain_string(value), precision);
}

template <typename T>
Json::Value to_json(const T& value) {
    return Json::Value(domain::format_text(value));
}

template <domain::AssetValue T>
Json::Value to_json(const T& value, const domain::AssetPrecision& precision) {
    return Json::Value(domain::format_text(value, precision));
}

}
