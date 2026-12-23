#pragma once

#include "identity/registration_service.hpp"

#include <optional>

#include <json/value.h>

namespace exchange::server::dto {
    std::optional<identity::RegistrationInput> parseRegistration(const Json::Value& json);
}
