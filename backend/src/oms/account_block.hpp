#pragma once

#include "db/status.hpp"
#include "domain/id.hpp"

#include <expected>
#include <functional>

namespace exchange::database {
    class Database;
}

namespace exchange::oms {
    class MarketQueue;

    struct AccountBlock {
            types::UserId owner;
            types::AccountId account;
            bool blocked;
    };

    enum class BlockResult {
        Updated,
        Missing,
        Busy
    };
    using BlockDone = std::function<void(std::expected<BlockResult, database::Status>)>;

    void setAccountBlock(
        database::Database& db,
        MarketQueue& queue,
        AccountBlock command,
        BlockDone done
    );
}
