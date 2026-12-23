#pragma once

#include "domain/value.hpp"

#include <json/value.h>

#include <expected>
#include <string_view>

namespace exchange::server::dto {
    struct EchoRequest {
        std::int64_t id;
        types::Decimal amount;
    };

    std::expected<EchoRequest, std::string_view> parse_echo_request(const Json::Value& json);
    Json::Value echo_response(std::int64_t id, const types::Decimal& amount, types::Timestamp checked_at);
}
