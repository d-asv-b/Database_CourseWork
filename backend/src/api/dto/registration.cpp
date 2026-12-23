#include "registration.hpp"

namespace exchange::server::dto {
    std::expected<
        identity::RegistrationInput,
        std::string_view
    > parseRegistration(const Json::Value& json) {
        if (
            !json.isObject() ||
            json.size() != 3 ||
            !json["email"].isString() ||
            !json["name"].isString() ||
            !json["password"].isString()
        ) {
            return std::unexpected("Expected email, name and password as strings.");
        }

        return identity::RegistrationInput{
            json["email"].asString(),
            json["name"].asString(),
            json["password"].asString()
        };
    }
}
