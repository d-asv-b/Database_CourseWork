#pragma once

#include "domain/id.hpp"
#include "domain/value.hpp"

#include <array>
#include <optional>
#include <string>
#include <vector>

namespace exchange::database {
    class Transaction;

    struct AccountView {
            types::AccountId id;
            types::AssetId assetId;
            std::string symbol;
            types::Amount balance;
            types::Amount reserved;
            types::Amount available;
    };

    class AccountRepository {
        public:
            // Отсутствие владельца обозначает системный счёт актива.
            static types::AccountId
            getOrCreate(Transaction& tx, std::optional<types::UserId> owner, types::AssetId asset);

            static std::array<std::optional<types::AccountId>, 2> findReceivingPair(
                Transaction& tx,
                types::UserId buyer,
                types::AssetId base,
                types::UserId seller,
                types::AssetId quote
            );

            static std::vector<AccountView> list(Transaction& tx, types::UserId owner);
    };
}
