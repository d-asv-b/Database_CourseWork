#pragma once

#include "transfers/transfer.hpp"

#include <expected>
#include <string_view>

namespace exchange::database {
    class Transaction;
}

namespace exchange::transfers {
    enum class Error {
        InvalidCommand,
        UnknownAsset,
        KeyConflict,
        AccountBlocked,
    };

    bool validRequestKey(std::string_view key);

    class TransferService {
        public:
            // Tx объединяет открытие счетов, проведение Ledger и итог запроса.
            // Результат доступен клиенту после COMMIT вызывающего кода.
            static std::expected<Transfer, Error> execute(
                database::Transaction& tx,
                types::UserId owner,
                const Command& command
            );
    };
}
