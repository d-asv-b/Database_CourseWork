#pragma once

#include "domain/enums.hpp"
#include "domain/id.hpp"
#include "domain/value.hpp"

#include <optional>
#include <string>

namespace exchange::transfers {
    struct Command {
            types::AssetId assetId;
            types::TransferDirection direction;
            types::Amount amount;
            std::string requestKey;
    };

    struct Transfer {
            types::FundTransferId id;
            types::AccountId accountId;
            types::AssetId assetId;
            types::TransferDirection direction;
            types::Amount amount;
            std::string requestKey;
            types::TransferStatus status;
            types::Timestamp createdAt;
            std::optional<types::Timestamp> completedAt;
    };

    inline constexpr int pageSize = 100;
}
