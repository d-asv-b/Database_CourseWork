#include "domain_json.hpp"

namespace exchange::server::detail {
    std::string readString(const Json::Value& value) {
        if (!value.isString()) {
            throw std::invalid_argument("Expected a JSON string");
        }
        return value.asString();
    }

    std::int32_t readInteger(const Json::Value& value) {
        // isInt() также принимает вещественные числа без дробной части, например 1.0.
        if ((value.type() != Json::intValue && value.type() != Json::uintValue) || !value.isInt()) {
            throw std::invalid_argument("Expected a 32-bit JSON integer");
        }
        return value.asInt();
    }
}
