#include "transfer_service.hpp"

#include "db/account_repository.hpp"
#include "db/ledger_repository.hpp"
#include "db/transfer_repository.hpp"
#include "domain/arithmetic.hpp"
#include "ledger/ledger_service.hpp"

#include <algorithm>
#include <array>
#include <stdexcept>
#include <utility>

namespace exchange::transfers {
    namespace {
        std::expected<Transfer, Error> replay(Transfer previous, const Command& command) {
            if (previous.direction != command.direction || previous.amount != command.amount) {
                return std::unexpected(Error::KeyConflict);
            }
            if (previous.status == types::TransferStatus::Pending) {
                throw std::logic_error("Committed transfer is still pending");
            }
            return previous;
        }
    }

    bool validRequestKey(std::string_view key) {
        return !key.empty() && key.size() <= 64 && std::ranges::all_of(key, [](char c) {
            return (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') ||
                   c == '-' || c == '_' || c == '.' || c == ':';
        });
    }

    std::expected<Transfer, Error> TransferService::execute(
        database::Transaction& tx,
        types::UserId owner,
        const Command& command
    ) {
        using namespace types;
        using database::AccountRepository;
        using database::LedgerRepository;
        using database::TransferRepository;

        if (command.assetId.value() <= 0 || !validRequestKey(command.requestKey) ||
            (command.direction != TransferDirection::Deposit &&
             command.direction != TransferDirection::Withdraw)) {
            return std::unexpected(Error::InvalidCommand);
        }

        // Итоговые переводы неизменны, поэтому повтор не требует блокировок счетов.
        if (auto previous =
                TransferRepository::find(tx, owner, command.assetId, command.requestKey)) {
            return replay(std::move(*previous), command);
        }

        const auto decimals = TransferRepository::lockAssetPrecision(tx, command.assetId);
        if (!decimals) {
            return std::unexpected(Error::UnknownAsset);
        }
        if (!command.amount.value().isPositive() ||
            !command.amount.value().isMultipleOf(assetUnit(*decimals))) {
            return std::unexpected(Error::InvalidCommand);
        }

        const auto user = AccountRepository::getOrCreate(tx, owner, command.assetId);
        const auto system = AccountRepository::getOrCreate(tx, std::nullopt, command.assetId);
        const auto [first, second] = std::minmax(user, system);
        // Ledger использует тот же порядок. FK перевода берётся после этих блокировок.
        if (!LedgerRepository::lockAccount(tx, first) ||
            !LedgerRepository::lockAccount(tx, second)) {
            throw std::logic_error("Transfer account disappeared");
        }
        // Отдельный SELECT после блокировок видит результат конкурентного запроса.
        if (auto previous =
                TransferRepository::find(tx, owner, command.assetId, command.requestKey)) {
            return replay(std::move(*previous), command);
        }

        const auto id = TransferRepository::create(tx, user, command);
        const auto userDelta = command.direction == TransferDirection::Deposit
                                   ? command.amount.value()
                                   : -command.amount.value();
        const std::array entries{
            ledger::Entry{user, Amount{userDelta}},
            ledger::Entry{system, Amount{-userDelta}}
        };
        const auto posted = ledger::LedgerService::post(tx, id, entries);
        if (posted) {
            return TransferRepository::finish(tx, id, command.assetId, TransferStatus::Completed);
        }

        if (posted.error() == ledger::PostingError::InsufficientFunds ||
            posted.error() == ledger::PostingError::BalanceOutOfRange) {
            return TransferRepository::finish(tx, id, command.assetId, TransferStatus::Rejected);
        }
        throw std::logic_error("Ledger rejected a prepared transfer");
    }
}
