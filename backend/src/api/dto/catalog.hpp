#pragma once

#include "catalog/catalog.hpp"

#include <expected>
#include <string_view>

#include <json/value.h>

namespace exchange::server::dto {
    std::expected<catalog::NewAsset, std::string_view> parseNewAsset(const Json::Value& json);
    std::expected<catalog::AssetDetails, std::string_view> parseAssetDetails(
        const Json::Value& json
    );
    std::expected<catalog::NewMarket, std::string_view> parseNewMarket(const Json::Value& json);
    std::expected<catalog::TradingParameters, std::string_view> parseParameters(
        const Json::Value& json
    );
    std::expected<types::MarketStatus, std::string_view> parseMarketStatus(const Json::Value& json);

    Json::Value assetResponse(const catalog::Asset& asset);
    Json::Value marketResponse(const catalog::Market& market);
}
