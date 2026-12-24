#pragma once

#include "domain/id.hpp"
#include "domain/value.hpp"

#include <variant>

namespace exchange::ledger {
    using Source = std::variant<types::TradeId, types::FundTransferId>;

    struct Entry {
            types::AccountId accountId;
            types::Amount amount;
    };

    struct ReservationUse {
            types::ReservationId id;
            types::AccountId accountId;
            types::Amount spent;
            types::Amount remaining;
    };

    enum class PostingError {
        InvalidEntry,
        UnknownAccount,
        UnknownSource,
        InvalidSource,
        AlreadyPosted,
        Unbalanced,
        InsufficientFunds,
        BalanceOutOfRange,
        InvalidReservation,
    };
}
