#include "ledger_service.hpp"

#include "db/ledger_repository.hpp"
#include "domain/arithmetic.hpp"

#include <algorithm>
#include <map>
#include <optional>
#include <stdexcept>
#include <utility>
#include <vector>

namespace exchange::ledger {
    namespace {
        using database::LedgerRepository;
        using database::Transaction;
        using namespace types;

        struct AccountChanges {
                std::optional<database::LedgerAccount> account;
                Integer delta;
                Integer spent;
                Integer released;
                Amount finalBalance{Decimal{}};
        };

        using Changes = std::map<AccountId, AccountChanges>;

        struct ReservationUpdate {
                ReservationUse use;
                ReservationStatus status = ReservationStatus::Active;
        };

        using ReservationUpdates = std::map<ReservationId, ReservationUpdate>;

        std::expected<LedgerTransactionType, PostingError> validateTransfer(
            Transaction& tx,
            FundTransferId id,
            const Changes& accounts,
            std::size_t entryCount
        ) {
            const auto transfer = LedgerRepository::lockTransfer(tx, id);
            if (!transfer) {
                return std::unexpected(PostingError::UnknownSource);
            }

            const bool validPair = entryCount == 2 && accounts.size() == 2;
            if (transfer->status != TransferStatus::Pending || !validPair) {
                return std::unexpected(PostingError::InvalidSource);
            }

            const auto user = accounts.find(transfer->accountId);
            if (user == accounts.end() || !user->second.account->owner) {
                return std::unexpected(PostingError::InvalidSource);
            }

            const bool deposit = transfer->direction == TransferDirection::Deposit;
            const auto& system =
                user == accounts.begin() ? accounts.rbegin()->second : accounts.begin()->second;
            const Integer userDelta =
                deposit ? transfer->amount.value().raw() : -transfer->amount.value().raw();

            const bool validSystemAccount =
                !system.account->owner && system.account->assetId == user->second.account->assetId;
            const bool amountsMatch = user->second.delta == userDelta && system.delta == -userDelta;
            if (!validSystemAccount || !amountsMatch) {
                return std::unexpected(PostingError::InvalidSource);
            }

            return deposit ? LedgerTransactionType::Deposit : LedgerTransactionType::Withdraw;
        }

        bool validTrade(const database::LedgerTrade& trade, const Changes& accounts) {
            if (accounts.size() != 4 || trade.buyer == trade.seller) {
                return false;
            }

            const auto cost = notional(trade.price, trade.quantity);
            std::map<std::pair<UserId, AssetId>, Integer> expected{
                {{trade.buyer, trade.base}, trade.quantity.value().raw()},
                {{trade.seller, trade.base}, -trade.quantity.value().raw()},
                {{trade.buyer, trade.quote}, -cost.value().raw()},
                {{trade.seller, trade.quote}, cost.value().raw()}
            };

            for (const auto& [id, change] : accounts) {
                const auto& account = *change.account;
                if (!account.owner) {
                    return false;
                }

                const auto leg = expected.find({*account.owner, account.assetId});
                if (leg == expected.end() || leg->second != change.delta) {
                    return false;
                }
                expected.erase(leg);
            }
            return expected.empty();
        }

        std::expected<void, PostingError> planReservations(
            Transaction& tx,
            const database::LedgerTrade& trade,
            ReservationUpdates& updates,
            Changes& accounts
        ) {
            if (updates.size() != 2) {
                return std::unexpected(PostingError::InvalidReservation);
            }

            std::vector<ReservationId> reservationIds;
            for (const auto& [id, update] : updates) {
                reservationIds.push_back(id);
            }
            const auto locked = LedgerRepository::lockReservations(tx, reservationIds);
            for (auto& [id, update] : updates) {
                const auto& use = update.use;
                auto& account = accounts.at(use.accountId);
                const auto found = locked.find(id);
                if (found == locked.end()) {
                    return std::unexpected(PostingError::InvalidReservation);
                }
                const auto* reservation = &found->second;
                const bool activeForAccount = reservation->accountId == use.accountId &&
                                              reservation->status == ReservationStatus::Active;
                if (!activeForAccount) {
                    return std::unexpected(PostingError::InvalidReservation);
                }

                const bool buyerOrder = reservation->orderId == trade.buyOrderId;
                const bool sellerOrder = reservation->orderId == trade.sellOrderId;
                if (!buyerOrder && !sellerOrder) {
                    return std::unexpected(PostingError::InvalidReservation);
                }

                const auto unit = assetUnit(account.account->decimals);
                const bool validSpent =
                    use.spent.value().isPositive() && use.spent.value().isMultipleOf(unit);
                const bool validRemaining =
                    !use.remaining.value().isNegative() && use.remaining.value().isMultipleOf(unit);
                if (!validSpent || !validRemaining) {
                    return std::unexpected(PostingError::InvalidReservation);
                }

                const auto owner = buyerOrder ? trade.buyer : trade.seller;
                const auto asset = buyerOrder ? trade.quote : trade.base;
                if (account.account->owner != owner || account.account->assetId != asset) {
                    return std::unexpected(PostingError::InvalidReservation);
                }

                const Integer reduction =
                    reservation->remaining.value().raw() - use.remaining.value().raw();
                if (reduction < use.spent.value().raw()) {
                    return std::unexpected(PostingError::InvalidReservation);
                }

                account.spent += use.spent.value().raw();
                account.released += reduction;

                if (use.remaining.value().isZero()) {
                    update.status = use.spent == reservation->remaining
                                        ? ReservationStatus::Consumed
                                        : ReservationStatus::Released;
                }
            }

            for (const auto& [id, account] : accounts) {
                if ((account.delta < 0 && account.spent != -account.delta) ||
                    (account.delta >= 0 && account.spent != 0)) {
                    return std::unexpected(PostingError::InvalidReservation);
                }
            }

            return {};
        }

        bool balanced(const Changes& accounts) {
            std::map<AssetId, Integer> totals;
            for (const auto& [id, account] : accounts) {
                totals[account.account->assetId] += account.delta;
            }
            return std::ranges::all_of(totals, [](const auto& total) { return total.second == 0; });
        }

        std::expected<void, PostingError> planBalances(
            Transaction& tx,
            Changes& accounts,
            std::span<const AccountId> accountIds
        ) {
            const auto totals = LedgerRepository::reserved(tx, accountIds);
            for (auto& [id, account] : accounts) {
                const auto& reserved = totals.at(id);
                const Integer nextReserved = reserved.value().raw() - account.released;
                const Integer nextBalance = account.account->balance.value().raw() + account.delta;
                if (nextReserved < 0) {
                    return std::unexpected(PostingError::InvalidReservation);
                }
                if (nextBalance < nextReserved) {
                    return std::unexpected(PostingError::InsufficientFunds);
                }

                try {
                    account.finalBalance = Amount{Decimal::fromRaw(nextBalance)};
                }
                catch (const std::overflow_error&) {
                    return std::unexpected(PostingError::BalanceOutOfRange);
                }
            }
            return {};
        }
    }

    std::expected<types::LedgerTransactionId, PostingError> LedgerService::post(
        database::Transaction& tx,
        const Source& source,
        std::span<const Entry> entries,
        std::span<const ReservationUse> reservations
    ) {
        if (entries.size() < 2) {
            return std::unexpected(PostingError::InvalidEntry);
        }

        Changes accounts;
        for (const auto& entry : entries) {
            if (entry.amount.value().isZero()) {
                return std::unexpected(PostingError::InvalidEntry);
            }
            accounts[entry.accountId].delta += entry.amount.value().raw();
        }

        ReservationUpdates updates;
        for (const auto& use : reservations) {
            if (!accounts.contains(use.accountId) || !updates.try_emplace(use.id, use).second) {
                return std::unexpected(PostingError::InvalidReservation);
            }
        }

        std::vector<AccountId> accountIds;
        for (const auto& [id, account] : accounts) {
            accountIds.push_back(id);
        }
        const auto locked = LedgerRepository::lockAccounts(tx, accountIds);
        if (locked.size() != accounts.size()) {
            return std::unexpected(PostingError::UnknownAccount);
        }
        for (auto& [id, account] : accounts) {
            account.account = locked.at(id);
        }

        if (LedgerRepository::posted(tx, source)) {
            return std::unexpected(PostingError::AlreadyPosted);
        }

        for (const auto& entry : entries) {
            const auto unit = assetUnit(accounts.at(entry.accountId).account->decimals);
            if (!entry.amount.value().isMultipleOf(unit)) {
                return std::unexpected(PostingError::InvalidEntry);
            }
        }

        if (!balanced(accounts)) {
            return std::unexpected(PostingError::Unbalanced);
        }

        auto type = types::LedgerTransactionType::Trade;
        if (const auto* tradeId = std::get_if<types::TradeId>(&source)) {
            const auto trade = LedgerRepository::trade(tx, *tradeId);
            if (!trade) {
                return std::unexpected(PostingError::UnknownSource);
            }

            try {
                if (entries.size() != 4 || !validTrade(*trade, accounts)) {
                    return std::unexpected(PostingError::InvalidSource);
                }
            }
            catch (const std::domain_error&) {
                return std::unexpected(PostingError::InvalidSource);
            }
            catch (const std::overflow_error&) {
                return std::unexpected(PostingError::BalanceOutOfRange);
            }

            const auto planned = planReservations(tx, *trade, updates, accounts);
            if (!planned) {
                return std::unexpected(planned.error());
            }
        }
        else {
            if (!updates.empty()) {
                return std::unexpected(PostingError::InvalidReservation);
            }

            const auto transfer = validateTransfer(
                tx,
                std::get<types::FundTransferId>(source),
                accounts,
                entries.size()
            );
            if (!transfer) {
                return std::unexpected(transfer.error());
            }
            type = *transfer;
        }

        if (const auto valid = planBalances(tx, accounts, accountIds); !valid) {
            return std::unexpected(valid.error());
        }

        const auto transaction = LedgerRepository::insertTransaction(tx, type, source);
        if (!transaction) {
            return std::unexpected(PostingError::AlreadyPosted);
        }

        std::vector<database::LedgerReservationUpdate> reserves;
        for (const auto& [id, update] : updates) {
            reserves.push_back({id, update.use.remaining, update.status});
        }
        LedgerRepository::saveReservations(tx, reserves);
        LedgerRepository::insertEntries(tx, *transaction, entries);

        std::vector<std::pair<AccountId, Amount>> balances;
        for (const auto& [id, change] : accounts) {
            balances.emplace_back(id, change.finalBalance);
        }
        LedgerRepository::saveBalances(tx, balances);

        return *transaction;
    }
}
