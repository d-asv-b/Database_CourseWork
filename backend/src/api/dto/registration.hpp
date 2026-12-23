#pragma once

#include "identity/registration_service.hpp"

#include <expected>
#include <string_view>

#include <json/value.h>

namespace exchange::server::dto {
    std::expected<
        identity::RegistrationInput,
        std::string_view
    > parseRegistration(const Json::Value& json);
}
