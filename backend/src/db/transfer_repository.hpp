#pragma once

#include "transfers/transfer.hpp"

#include <optional>
#include <string>
#include <vector>

namespace exchange::database {
    class Transaction;

    class TransferRepository {
        public:
            // Защищает точность актива, пока открываются счета.
            static std::optional<int> lockAssetPrecision(Transaction& tx, types::AssetId id);

            static std::optional<transfers::Transfer> find(
                Transaction& tx,
                types::UserId owner,
                types::AssetId asset,
                const std::string& key
            );

            static types::FundTransferId create(
                Transaction& tx,
                types::AccountId account,
                const transfers::Command& command
            );

            static transfers::Transfer finish(
                Transaction& tx,
                types::FundTransferId id,
                types::AssetId asset,
                types::TransferStatus status
            );

            static std::vector<transfers::Transfer> history(
                Transaction& tx,
                types::UserId owner,
                std::optional<types::FundTransferId> before
            );
    };
}
