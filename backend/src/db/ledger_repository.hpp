#pragma once

#include "domain/enums.hpp"
#include "ledger/posting.hpp"

#include <optional>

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

    class LedgerRepository {
        public:
            static std::optional<LedgerAccount> lockAccount(Transaction& tx, types::AccountId id);
            static std::optional<LedgerReservation> lockReservation(
                Transaction& tx,
                types::ReservationId id,
                types::AccountId account
            );
            static types::Amount reserved(Transaction& tx, types::AccountId id);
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
            static void insertEntry(
                Transaction& tx,
                types::LedgerTransactionId id,
                const ledger::Entry& entry
            );
            static void saveBalance(
                Transaction& tx,
                types::AccountId id,
                const types::Amount& balance
            );
            static void saveReservation(
                Transaction& tx,
                const ledger::ReservationUse& use,
                types::ReservationStatus status
            );
    };
}
