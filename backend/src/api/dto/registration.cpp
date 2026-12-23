#include "registration.hpp"

namespace exchange::server::dto {
    std::expected<identity::RegistrationInput, std::string_view>
    parseRegistration(const Json::Value& json) {
        constexpr auto invalidFields = "Expected email, name and password as strings.";
        const char* begin = nullptr;
        const char* end = nullptr;
        if (!json.isObject() || json.size() != 3 || !json["email"].isString() ||
            !json["name"].isString() || !json["password"].getString(&begin, &end)) {
            return std::unexpected(invalidFields);
        }

        return identity::RegistrationInput{
            json["email"].asString(),
            json["name"].asString(),
            identity::Password{std::string_view(begin, end)}
        };
    }
}
