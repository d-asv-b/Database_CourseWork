#include "echo.hpp"

#include "api/domain_json.hpp"

namespace exchange::server::dto {
    std::expected<EchoRequest, std::string_view> parse_echo_request(const Json::Value& json) {
        constexpr auto invalid_fields = "Expected id (BIGINT) and amount (NUMERIC(40,20)) as strings.";
        if (!json.isObject() || json.size() != 2 || !json.isMember("id") || !json.isMember("amount")) {
            return std::unexpected(invalid_fields);
        }

        try {
            return EchoRequest{fromJson<std::int64_t>(json["id"]), fromJson<types::Decimal>(json["amount"])};
        }
        catch (const std::invalid_argument&) {
            return std::unexpected(invalid_fields);
        }
        catch (const std::overflow_error&) {
            return std::unexpected("Amount is outside the NUMERIC(40,20) range.");
        }
    }

    Json::Value echo_response(std::int64_t id, const types::Decimal& amount, types::Timestamp checked_at) {
        Json::Value response;
        response["id"] = toJson(id);
        response["amount"] = toJson(amount);
        response["checked_at"] = toJson(checked_at);
        return response;
    }
}
