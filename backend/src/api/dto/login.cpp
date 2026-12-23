#include "login.hpp"

namespace exchange::server::dto {
    std::expected<
        identity::LoginInput,
        std::string_view
    > parseLogin(const Json::Value& json) {
        const char* begin = nullptr;
        const char* end = nullptr;

        if (
            !json.isObject() ||
            json.size() != 2 ||
            !json["email"].isString() ||
            !json["password"].getString(&begin, &end)
        ){
            return std::unexpected("Expected email and password as strings.");
        }

        return identity::LoginInput{
            json["email"].asString(),
            identity::Password{std::string_view(begin, end)}
        };
    }
}
