#pragma once

#include "transfers/transfer.hpp"

#include <expected>
#include <string_view>

#include <json/value.h>

namespace exchange::server::dto {
    std::expected<transfers::Command, std::string_view> parseTransfer(const Json::Value& body);
    Json::Value transferResponse(const transfers::Transfer& transfer);
}
