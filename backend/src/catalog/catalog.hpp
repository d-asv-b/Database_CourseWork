#pragma once

#include "domain/enums.hpp"
#include "domain/id.hpp"
#include "domain/value.hpp"

#include <cstdint>
#include <string>

namespace exchange::catalog {
    inline constexpr int pageSize = 100;

    struct AssetDetails {
            std::string name;
            std::int16_t decimals;
    };

    struct NewAsset {
            std::string symbol;
            AssetDetails details;
    };

    struct Asset {
            types::AssetId id;
            std::string symbol;
            AssetDetails details;
    };

    struct TradingParameters {
            types::Price tickSize;
            types::Quantity quantityStep;
            types::Quantity minQuantity;

            bool operator==(const TradingParameters&) const = default;
    };

    struct NewMarket {
            types::AssetId baseAssetId;
            types::AssetId quoteAssetId;
            TradingParameters parameters;
    };

    struct Market {
            types::MarketId id;
            types::AssetId baseAssetId;
            types::AssetId quoteAssetId;
            TradingParameters parameters;
            types::MarketStatus status;
    };
}
