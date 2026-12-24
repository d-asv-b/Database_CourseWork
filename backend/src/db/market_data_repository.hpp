#pragma once

#include "domain/id.hpp"
#include "domain/value.hpp"

#include <optional>
#include <string>
#include <vector>

namespace exchange::database {
    class Transaction;

    struct PriceLevel {
            types::Price price;
            // Сумма объёмов может выходить за диапазон количества отдельного ордера.
            std::string quantity;
    };

    struct BookSnapshot {
            std::vector<PriceLevel> bids;
            std::vector<PriceLevel> asks;
            std::optional<types::Price> lastPrice;
    };

    struct TradeSummary {
            types::TradeId id;
            types::Price price;
            types::Quantity quantity;
            types::Timestamp executedAt;
    };

    struct TradeFilter {
            int limit;
            std::optional<types::TradeId> before;
            std::optional<types::Timestamp> from;
            std::optional<types::Timestamp> to;
    };

    struct TradePage {
            std::vector<TradeSummary> items;
            std::optional<types::TradeId> nextBefore;
            bool validCursor;
    };

    class MarketDataRepository {
        public:
            static std::optional<BookSnapshot> book(
                Transaction& tx,
                types::MarketId market,
                int depth
            );
            static std::optional<TradePage> trades(
                Transaction& tx,
                types::MarketId market,
                const TradeFilter& filter
            );
    };
}
