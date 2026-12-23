#include "registration.hpp"

namespace exchange::server::dto {
    std::optional<identity::RegistrationInput> parseRegistration(const Json::Value& json) {
        if (!json.isObject() || json.size() != 3 || !json["email"].isString() ||
            !json["name"].isString() || !json["password"].isString()) {
            return std::nullopt;
        }
        return identity::RegistrationInput{
            json["email"].asString(),
            json["name"].asString(),
            json["password"].asString()
        };
    }
}
