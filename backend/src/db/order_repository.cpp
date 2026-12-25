#include "order_repository.hpp"

#include "db/database.hpp"
#include "db/domain_sql.hpp"

#include <stdexcept>

namespace exchange::database {
    namespace {
        oms::Order readOrder(const pqxx::row_ref& row) {
            return {
                row["id"].as<types::OrderId>(),
                row["user_id"].as<types::UserId>(),
                row["market_id"].as<types::MarketId>(),
                row["side"].as<types::OrderSide>(),
                row["order_type"].as<types::OrderType>(),
                row["quantity"].as<types::Quantity>(),
                row["price"].as<std::optional<types::Price>>(),
                row["created_at"].as<types::Timestamp>(),
                row["updated_at"].as<std::optional<types::Timestamp>>(),
                {row["status"].as<types::OrderStatus>(),
                 row["filled_quantity"].as<types::Quantity>(),
                 row["matching_pending"].as<bool>()}
            };
        }

        std::optional<oms::Order> readOptional(const pqxx::result& result) {
            if (result.empty()) {
                return std::nullopt;
            }
            return readOrder(result.one_row_ref());
        }

        std::vector<oms::Order> readOrders(const pqxx::result& result) {
            std::vector<oms::Order> orders;
            orders.reserve(result.size());
            for (const auto row : result) {
                orders.push_back(readOrder(row));
            }
            return orders;
        }

        oms::Order insertOrder(
            Transaction& tx,
            const oms::PlaceOrder& command,
            types::OrderStatus status
        ) {
            static constexpr auto insert = R"sql(
                    INSERT INTO orders (
                        user_id, market_id, side, order_type, status, quantity, price,
                        matching_pending, request_key, request_budget, created_at
                    )
                    VALUES (
                        $1, $2, $3, $4, $5, $6, $7, $8, $9, $10,
                        GREATEST(clock_timestamp(), (
                            SELECT created_at
                            FROM orders
                            WHERE market_id = $2
                            ORDER BY created_at DESC, id DESC
                            LIMIT 1
                        ))
                    )
                    RETURNING *
                )sql";
            const auto result = tx.exec(
                insert,
                pqxx::params{
                    command.userId,
                    command.marketId,
                    command.side,
                    command.type,
                    status,
                    command.quantity,
                    command.price,
                    status == types::OrderStatus::Open,
                    command.requestKey,
                    command.requestKey ? command.maxQuoteAmount : std::nullopt
                }
            );
            return readOrder(result.one_row_ref());
        }

        oms::Order lockOrder(Transaction& tx, types::MarketId marketId, types::OrderId id) {
            constexpr auto query =
                "SELECT * FROM orders WHERE market_id = $1 AND id = $2 FOR UPDATE";
            const auto result = tx.exec(query, pqxx::params{marketId, id});
            if (result.empty()) {
                throw std::out_of_range("Order not found on this market");
            }

            return readOrder(result.one_row_ref());
        }

        void requireActiveMarket(const OrderMarket& market) {
            if (market.status != types::MarketStatus::Active) {
                throw std::domain_error("Market is inactive");
            }
        }
    }

    std::optional<OrderRepository::PreviousRequest> OrderRepository::lockRequest(
        Transaction& tx,
        const oms::PlaceOrder& command
    ) {
        // Очереди разных рынков независимы. После ожидания читаем свежий снимок READ COMMITTED.
        static constexpr auto lock = "SELECT pg_advisory_xact_lock(hashtextextended($1, $2))";
        tx.exec(lock, pqxx::params{command.requestKey.value(), command.userId});
        static constexpr auto lookup = R"sql(
            SELECT *
            FROM orders
            WHERE user_id = $1 AND request_key = $2
        )sql";
        const auto result = tx.exec(lookup, pqxx::params{command.userId, command.requestKey});
        if (result.empty()) {
            return std::nullopt;
        }
        const auto row = result.one_row_ref();
        auto order = readOrder(row);
        const auto budget = row["request_budget"].as<std::optional<types::Amount>>();
        const bool sameMarket = order.marketId == command.marketId && order.side == command.side;
        const bool sameTerms = order.type == command.type && order.quantity == command.quantity;
        const bool samePrice = order.price == command.price && budget == command.maxQuoteAmount;
        return PreviousRequest{std::move(order), sameMarket && sameTerms && samePrice};
    }

    oms::Order OrderRepository::saveProgress(
        Transaction& tx,
        types::OrderId id,
        const oms::OrderProgress& progress
    ) {
        static constexpr auto query = R"sql(
            UPDATE orders
            SET
                status = $2,
                filled_quantity = $3,
                matching_pending = $4,
                updated_at = GREATEST(clock_timestamp(), created_at, updated_at)
            WHERE id = $1 AND status IN ('OPEN', 'PARTIALLY_FILLED')
            RETURNING *
        )sql";
        const auto result = tx.exec(
            query,
            pqxx::params{id, progress.status, progress.filledQuantity, progress.matchingPending}
        );
        if (result.empty()) {
            throw std::logic_error("Failed to update a locked active order");
        }

        return readOrder(result.one_row_ref());
    }

    std::array<oms::Order, 2> OrderRepository::saveFillProgress(
        Transaction& tx,
        types::OrderId buy,
        const oms::OrderProgress& buyProgress,
        types::OrderId sell,
        const oms::OrderProgress& sellProgress
    ) {
        constexpr auto query = R"sql(
            UPDATE orders AS o
            SET status = progress.status,
                filled_quantity = progress.filled,
                matching_pending = progress.pending,
                updated_at = GREATEST(clock_timestamp(), o.created_at, o.updated_at)
            FROM (VALUES ($1::bigint, $2::text, $3::numeric, $4::boolean),
                         ($5::bigint, $6::text, $7::numeric, $8::boolean))
                AS progress(id, status, filled, pending)
            WHERE o.id = progress.id AND o.status IN ('OPEN', 'PARTIALLY_FILLED')
            RETURNING o.*
        )sql";
        const auto rows = tx.exec(
            query,
            pqxx::params{
                buy,
                buyProgress.status,
                buyProgress.filledQuantity,
                buyProgress.matchingPending,
                sell,
                sellProgress.status,
                sellProgress.filledQuantity,
                sellProgress.matchingPending
            }
        );
        if (rows.size() != 2) {
            throw std::logic_error("Failed to update both locked orders");
        }
        auto first = readOrder(rows[0]);
        auto second = readOrder(rows[1]);
        if (first.id == buy) {
            return {std::move(first), std::move(second)};
        }
        return {std::move(second), std::move(first)};
    }

    std::array<oms::Order, 2> OrderRepository::lockActiveOrders(
        Transaction& tx,
        types::MarketId marketId,
        types::OrderId first,
        types::OrderId second
    ) {
        if (first == second) {
            throw std::invalid_argument("Matching requires two distinct orders");
        }

        static constexpr auto query = R"sql(
            SELECT * FROM orders
            WHERE market_id = $1 AND id IN ($2, $3)
            ORDER BY id
            FOR UPDATE
        )sql";
        const auto result = tx.exec(query, pqxx::params{marketId, first, second});
        if (result.size() != 2) {
            throw std::out_of_range("Both orders must belong to the market");
        }

        std::array orders{readOrder(result[0]), readOrder(result[1])};
        const bool bothActive = orders[0].isActive() && orders[1].isActive();
        if (!bothActive) {
            throw std::domain_error("Matching requires two active orders");
        }

        return orders;
    }

    types::TradeId OrderRepository::insertTrade(
        Transaction& tx,
        types::MarketId marketId,
        types::OrderId buy,
        types::OrderId sell,
        const types::Price& price,
        const types::Quantity& quantity
    ) {
        static constexpr auto query = R"sql(
            INSERT INTO trades (market_id, buy_order_id, sell_order_id, price, quantity, executed_at)
            VALUES ($1, $2, $3, $4, $5, clock_timestamp())
            RETURNING id
        )sql";
        const auto result = tx.exec(query, pqxx::params{marketId, buy, sell, price, quantity});

        return result.one_row()[0].as<types::TradeId>();
    }

    OrderMarket OrderRepository::lockMarket(Transaction& tx, types::MarketId id) const {
        constexpr auto query = R"sql(
                SELECT m.status, m.base_asset_id, m.quote_asset_id,
                    m.tick_size, m.quantity_step, m.min_quantity,
                    b.decimals AS base_decimals, q.decimals AS quote_decimals
                FROM markets AS m
                JOIN assets AS b ON b.id = m.base_asset_id
                JOIN assets AS q ON q.id = m.quote_asset_id
                WHERE m.id = $1
                FOR UPDATE OF m
            )sql";
        const auto result = tx.exec(query, pqxx::params{id});
        if (result.empty()) {
            throw std::out_of_range("Market not found");
        }

        const auto row = result.one_row();

        return {
            row["status"].as<types::MarketStatus>(),
            row["base_asset_id"].as<types::AssetId>(),
            row["quote_asset_id"].as<types::AssetId>(),
            types::MarketRules{
                row["tick_size"].as<types::Price>(),
                row["quantity_step"].as<types::Quantity>(),
                row["min_quantity"].as<types::Quantity>(),
                row["base_decimals"].as<int>(),
                row["quote_decimals"].as<int>()
            }
        };
    }

    oms::Order OrderRepository::insertAccepted(
        Transaction& tx,
        const oms::PlaceOrder& command
    ) const {
        return insertOrder(tx, command, types::OrderStatus::Open);
    }

    oms::Order OrderRepository::recordRejected(
        Transaction& tx,
        const oms::PlaceOrder& command
    ) const {
        oms::validateOrderShape(command);
        (void)lockMarket(tx, command.marketId);
        return insertOrder(tx, command, types::OrderStatus::Rejected);
    }

    std::optional<oms::Order> OrderRepository::find(Transaction& tx, types::OrderId id) const {
        constexpr auto query = "SELECT * FROM orders WHERE id = $1";
        return readOptional(tx.exec(query, pqxx::params{id}));
    }

    std::optional<oms::Order> OrderRepository::findOpen(Transaction& tx, types::OrderId id) const {
        auto order = find(tx, id);
        if (order && order->isActive()) {
            return order;
        }
        return std::nullopt;
    }

    std::optional<oms::Order> OrderRepository::findPending(
        Transaction& tx,
        types::MarketId marketId
    ) const {
        constexpr auto query = "SELECT * FROM orders WHERE market_id = $1 AND matching_pending";
        return readOptional(tx.exec(query, pqxx::params{marketId}));
    }

    std::vector<oms::Order> OrderRepository::listResting(
        Transaction& tx,
        types::MarketId marketId
    ) const {
        constexpr auto query = R"sql(
                SELECT *
                FROM orders
                WHERE market_id = $1 AND order_type = 'LIMIT'
                    AND status IN ('OPEN', 'PARTIALLY_FILLED') AND NOT matching_pending
                ORDER BY created_at, id
            )sql";
        return readOrders(tx.exec(query, pqxx::params{marketId}));
    }

    std::vector<oms::Order> OrderRepository::history(
        Transaction& tx,
        types::UserId userId,
        std::int32_t limit,
        std::optional<OrderHistoryCursor> before,
        bool openOnly
    ) const {
        if (limit < 1 || limit > 200) {
            throw std::invalid_argument("History page size must be between 1 and 200");
        }

        const auto createdAt = before ? std::optional{before->createdAt} : std::nullopt;
        const auto id = before ? std::optional{before->id} : std::nullopt;
        constexpr auto query = R"sql(
                SELECT *
                FROM orders
                WHERE user_id = $1
                    AND ($2::timestamptz IS NULL OR (created_at, id) < ($2, $3))
                    AND (
                        NOT $5::boolean OR status IN ('OPEN', 'PARTIALLY_FILLED')
                    )
                ORDER BY created_at DESC, id DESC
                LIMIT $4
            )sql";

        return readOrders(tx.exec(query, pqxx::params{userId, createdAt, id, limit, openOnly}));
    }

    std::array<oms::Order, 2> OrderRepository::lockForMatching(
        Transaction& tx,
        types::MarketId marketId,
        types::OrderId first,
        types::OrderId second
    ) const {
        requireActiveMarket(lockMarket(tx, marketId));

        return lockActiveOrders(tx, marketId, first, second);
    }

    std::array<oms::Order, 2> OrderRepository::applyMatch(
        Transaction& tx,
        types::MarketId marketId,
        types::OrderId first,
        types::OrderId second,
        const types::Quantity& amount
    ) const {
        const auto market = lockMarket(tx, marketId);
        requireActiveMarket(market);
        const auto orders = lockActiveOrders(tx, marketId, first, second);
        const auto& [left, right] = orders;
        if (left.side == right.side ||
            left.progress.matchingPending == right.progress.matchingPending) {
            throw std::domain_error("Expected opposing resting and pending orders");
        }
        const auto leftProgress = left.afterFill(amount, market.rules);
        const auto rightProgress = right.afterFill(amount, market.rules);

        return {saveProgress(tx, left.id, leftProgress), saveProgress(tx, right.id, rightProgress)};
    }

    oms::Order OrderRepository::applyFill(
        Transaction& tx,
        types::MarketId marketId,
        types::OrderId id,
        const types::Quantity& amount
    ) const {
        const auto market = lockMarket(tx, marketId);
        requireActiveMarket(market);
        const auto order = lockOrder(tx, marketId, id);

        return saveProgress(tx, id, order.afterFill(amount, market.rules));
    }

    oms::Order OrderRepository::rest(
        Transaction& tx,
        types::MarketId marketId,
        types::OrderId id
    ) const {
        requireActiveMarket(lockMarket(tx, marketId));
        return saveProgress(tx, id, lockOrder(tx, marketId, id).afterRest());
    }

    std::expected<oms::Order, oms::CancelError> OrderRepository::cancel(
        Transaction& tx,
        types::MarketId marketId,
        types::OrderId id,
        types::UserId owner
    ) const {
        (void)lockMarket(tx, marketId);

        const auto order = lockOrder(tx, marketId, id);
        if (owner != order.userId) {
            return std::unexpected(oms::CancelError::NotOwner);
        }
        if (!order.isActive()) {
            return std::unexpected(oms::CancelError::InvalidOrderState);
        }

        if (findPending(tx, marketId)) {
            return std::unexpected(oms::CancelError::InvalidOrderState);
        }

        return saveProgress(tx, id, order.afterCancel());
    }

    bool OrderRepository::cancelResting(Transaction& tx, types::MarketId market) const {
        if (findPending(tx, market)) {
            return false;
        }

        constexpr auto lockOrders = R"sql(
            SELECT id FROM orders
            WHERE market_id = $1 AND status IN ('OPEN', 'PARTIALLY_FILLED')
            ORDER BY id FOR UPDATE
        )sql";
        const auto count = tx.exec(lockOrders, pqxx::params{market}).size();
        if (!count) {
            return true;
        }

        constexpr auto lockAccounts = R"sql(
            SELECT a.id FROM accounts AS a
            JOIN reservations AS r ON r.account_id = a.id
            JOIN orders AS o ON o.id = r.order_id
            WHERE o.market_id = $1 AND o.status IN ('OPEN', 'PARTIALLY_FILLED')
            ORDER BY a.id FOR UPDATE OF a
        )sql";
        tx.exec(lockAccounts, pqxx::params{market});

        constexpr auto release = R"sql(
            UPDATE reservations AS r
            SET remaining_amount = 0, status = 'RELEASED'
            FROM orders AS o
            WHERE o.market_id = $1 AND o.status IN ('OPEN', 'PARTIALLY_FILLED')
                AND r.order_id = o.id AND r.status = 'ACTIVE'
        )sql";
        constexpr auto cancel = R"sql(
            UPDATE orders
            SET status = 'CANCELED', updated_at = GREATEST(clock_timestamp(), created_at, updated_at)
            WHERE market_id = $1 AND status IN ('OPEN', 'PARTIALLY_FILLED')
        )sql";
        const auto released = tx.exec(release, pqxx::params{market}).affected_rows();
        const auto canceled = tx.exec(cancel, pqxx::params{market}).affected_rows();
        if (released != count || canceled != count) {
            throw std::logic_error("Market cancellation requires one active reserve per order");
        }
        return true;
    }

    oms::Order OrderRepository::cancelByOms(
        Transaction& tx,
        types::MarketId marketId,
        types::OrderId id
    ) const {
        (void)lockMarket(tx, marketId);
        return saveProgress(tx, id, lockOrder(tx, marketId, id).afterCancel());
    }
}
