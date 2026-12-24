#include "transfer.hpp"

#include "api/domain_json.hpp"

#include <stdexcept>

namespace exchange::server::dto {
    std::expected<transfers::Command, std::string_view> parseTransfer(const Json::Value& body) {
        constexpr auto invalid = "Expected asset_id, direction and amount as strings.";

        if (!body.isObject() || body.size() != 3) {
            return std::unexpected(invalid);
        }

        const bool hasRequiredFields =
            body.isMember("asset_id") && body.isMember("direction") && body.isMember("amount");
        if (!hasRequiredFields) {
            return std::unexpected(invalid);
        }

        try {
            return transfers::Command{
                fromJson<types::AssetId>(body["asset_id"]),
                fromJson<types::TransferDirection>(body["direction"]),
                fromJson<types::Amount>(body["amount"]),
                {}
            };
        }
        catch (const std::invalid_argument&) {
            return std::unexpected(invalid);
        }
        catch (const std::overflow_error&) {
            return std::unexpected("Amount is outside the NUMERIC(40,20) range.");
        }
    }

    Json::Value transferResponse(const transfers::Transfer& transfer) {
        Json::Value body;
        body["id"] = toJson(transfer.id);
        body["account_id"] = toJson(transfer.accountId);
        body["asset_id"] = toJson(transfer.assetId);
        body["direction"] = toJson(transfer.direction);
        body["amount"] = toJson(transfer.amount);
        body["request_key"] = transfer.requestKey;
        body["status"] = toJson(transfer.status);
        body["created_at"] = toJson(transfer.createdAt);
        body["completed_at"] = toJson(transfer.completedAt);
        return body;
    }
}
