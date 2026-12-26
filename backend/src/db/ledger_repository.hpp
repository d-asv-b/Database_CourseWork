#pragma once

#include "domain/enums.hpp"
#include "ledger/posting.hpp"

#include <map>
#include <optional>
#include <span>
#include <utility>

namespace exchange::database {
    class Transaction;

    struct LedgerAccount {
            types::AssetId assetId;
            std::optional<types::UserId> owner;
            types::Amount balance;
            int decimals;
    };

    struct LedgerReservation {
            types::AccountId accountId;
            types::OrderId orderId;
            types::Amount remaining;
            types::ReservationStatus status;
    };

    struct LedgerTrade {
            types::OrderId buyOrderId;
            types::OrderId sellOrderId;
            types::UserId buyer;
            types::UserId seller;
            types::AssetId base;
            types::AssetId quote;
            types::Price price;
            types::Quantity quantity;
    };

    struct LedgerTransfer {
            types::AccountId accountId;
            types::Amount amount;
            types::TransferDirection direction;
            types::TransferStatus status;
    };

    struct LedgerReservationUpdate {
            types::ReservationId id;
            types::Amount remaining;
            types::ReservationStatus status;
    };

    class LedgerRepository {
        public:
            static std::optional<LedgerAccount> lockAccount(Transaction& tx, types::AccountId id);
            static std::map<types::AccountId, LedgerAccount> lockAccounts(
                Transaction& tx,
                std::span<const types::AccountId> ids
            );
            static std::map<types::ReservationId, LedgerReservation> lockReservations(
                Transaction& tx,
                std::span<const types::ReservationId> ids
            );
            static std::map<types::AccountId, types::Amount> reserved(
                Transaction& tx,
                std::span<const types::AccountId> ids
            );
            static std::optional<LedgerTrade> trade(Transaction& tx, types::TradeId id);
            static std::optional<LedgerTransfer> lockTransfer(
                Transaction& tx,
                types::FundTransferId id
            );
            static bool posted(Transaction& tx, const ledger::Source& source);
            static std::optional<types::LedgerTransactionId> insertTransaction(
                Transaction& tx,
                types::LedgerTransactionType type,
                const ledger::Source& source
            );
            static void insertEntries(
                Transaction& tx,
                types::LedgerTransactionId id,
                std::span<const ledger::Entry> entries
            );
            static void saveBalances(
                Transaction& tx,
                std::span<const std::pair<types::AccountId, types::Amount>> balances
            );
            static void saveReservations(
                Transaction& tx,
                std::span<const LedgerReservationUpdate> updates
            );
    };
}
