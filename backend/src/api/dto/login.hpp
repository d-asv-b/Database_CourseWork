#pragma once

#include "identity/authentication_service.hpp"

#include <expected>
#include <string_view>

#include <json/value.h>

namespace exchange::server::dto {
    std::expected<identity::LoginInput, std::string_view> parseLogin(const Json::Value& json);
}
