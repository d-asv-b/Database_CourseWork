#include "catalog.hpp"

#include "api/domain_json.hpp"

#include <algorithm>
#include <initializer_list>
#include <stdexcept>

namespace exchange::server::dto {
    namespace {
        template <typename Read>
        auto parse(const Json::Value& json, std::initializer_list<const char*> keys, Read read)
            -> std::expected<decltype(read(json)), std::string_view> {
            if (!json.isObject() || json.size() != keys.size() ||
                !std::ranges::all_of(keys, [&json](const char* key) {
                    return json.isMember(key);
                })) {
                return std::unexpected("Unexpected or missing catalog fields.");
            }
            try {
                return read(json);
            }
            catch (const std::invalid_argument&) {
                return std::unexpected("Invalid catalog field value or type.");
            }
            catch (const std::overflow_error&) {
                return std::unexpected("Catalog field value is outside the supported range.");
            }
        }

        catalog::AssetDetails assetDetails(const Json::Value& json) {
            return {fromJson<std::string>(json["name"]), fromJson<std::int16_t>(json["decimals"])};
        }

        catalog::TradingParameters tradingParameters(const Json::Value& json) {
            return {
                fromJson<types::Price>(json["tick_size"]),
                fromJson<types::Quantity>(json["quantity_step"]),
                fromJson<types::Quantity>(json["min_quantity"])
            };
        }
    }

    std::expected<catalog::NewAsset, std::string_view> parseNewAsset(const Json::Value& json) {
        return parse(json, {"symbol", "name", "decimals"}, [](const Json::Value& body) {
            return catalog::NewAsset{fromJson<std::string>(body["symbol"]), assetDetails(body)};
        });
    }

    std::expected<catalog::AssetDetails, std::string_view> parseAssetDetails(
        const Json::Value& json
    ) {
        return parse(json, {"name", "decimals"}, assetDetails);
    }

    std::expected<catalog::NewMarket, std::string_view> parseNewMarket(const Json::Value& json) {
        return parse(
            json,
            {"base_asset_id", "quote_asset_id", "tick_size", "quantity_step", "min_quantity"},
            [](const Json::Value& body) {
                return catalog::NewMarket{
                    fromJson<types::AssetId>(body["base_asset_id"]),
                    fromJson<types::AssetId>(body["quote_asset_id"]),
                    tradingParameters(body)
                };
            }
        );
    }

    std::expected<catalog::TradingParameters, std::string_view> parseParameters(
        const Json::Value& json
    ) {
        return parse(json, {"tick_size", "quantity_step", "min_quantity"}, tradingParameters);
    }

    std::expected<types::MarketStatus, std::string_view> parseMarketStatus(
        const Json::Value& json
    ) {
        return parse(json, {"status"}, [](const Json::Value& body) {
            return fromJson<types::MarketStatus>(body["status"]);
        });
    }

    Json::Value assetResponse(const catalog::Asset& asset) {
        Json::Value body;
        body["id"] = toJson(asset.id);
        body["symbol"] = toJson(asset.symbol);
        body["name"] = toJson(asset.details.name);
        body["decimals"] = toJson(asset.details.decimals);
        return body;
    }

    Json::Value marketResponse(const catalog::Market& market) {
        Json::Value body;
        body["id"] = toJson(market.id);
        body["base_asset_id"] = toJson(market.baseAssetId);
        body["quote_asset_id"] = toJson(market.quoteAssetId);
        body["tick_size"] = toJson(market.parameters.tickSize);
        body["quantity_step"] = toJson(market.parameters.quantityStep);
        body["min_quantity"] = toJson(market.parameters.minQuantity);
        body["status"] = toJson(market.status);
        return body;
    }
}
