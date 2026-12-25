#pragma once

#include "oms/order.hpp"

#include <array>
#include <cstdint>
#include <expected>
#include <optional>
#include <vector>

namespace exchange::oms {
    class AdmissionService;
    class SettlementService;
}

namespace exchange::database {
    class Transaction;

    struct OrderMarket {
            types::MarketStatus status;
            types::AssetId baseAssetId;
            types::AssetId quoteAssetId;
            types::MarketRules rules;
    };

    struct OrderHistoryCursor {
            types::Timestamp createdAt;
            types::OrderId id;
    };

    // Работает в транзакции OMS. Проверка средств и запись резерва входят в ту же
    // транзакцию приёма. Бюджет MARKET BUY хранится в резерве.
    class OrderRepository {
        private:
            friend class oms::AdmissionService;
            friend class oms::SettlementService;

            // Вызывающий код уже заблокировал рынок и проверил его статус.
            static std::array<oms::Order, 2> lockActiveOrders(
                Transaction& tx,
                types::MarketId marketId,
                types::OrderId first,
                types::OrderId second
            );
            static oms::Order saveProgress(
                Transaction& tx,
                types::OrderId id,
                const oms::OrderProgress& progress
            );
            static std::array<oms::Order, 2> saveFillProgress(
                Transaction& tx,
                types::OrderId buy,
                const oms::OrderProgress& buyProgress,
                types::OrderId sell,
                const oms::OrderProgress& sellProgress
            );
            static types::TradeId insertTrade(
                Transaction& tx,
                types::MarketId marketId,
                types::OrderId buy,
                types::OrderId sell,
                const types::Price& price,
                const types::Quantity& quantity
            );

            // После lockMarket и проверки приёма в той же транзакции.
            oms::Order insertAccepted(Transaction& tx, const oms::PlaceOrder& command) const;

        public:
            struct PreviousRequest {
                    oms::Order order;
                    bool matches;
            };
            static std::optional<PreviousRequest> lockRequest(
                Transaction& tx,
                const oms::PlaceOrder& command
            );

            [[nodiscard]]
            OrderMarket lockMarket(Transaction& tx, types::MarketId id) const;

            // Сохраняет структурно корректную заявку, отклонённую по бизнес-правилу.
            [[nodiscard]]
            oms::Order recordRejected(Transaction& tx, const oms::PlaceOrder& command) const;
            [[nodiscard]]
            std::optional<oms::Order> find(Transaction& tx, types::OrderId id) const;
            [[nodiscard]]
            std::optional<oms::Order> findOpen(Transaction& tx, types::OrderId id) const;
            [[nodiscard]]
            std::optional<oms::Order> findPending(Transaction& tx, types::MarketId marketId) const;
            [[nodiscard]]
            std::vector<oms::Order> listResting(Transaction& tx, types::MarketId marketId) const;
            [[nodiscard]]
            std::vector<oms::Order> history(
                Transaction& tx,
                types::UserId userId,
                std::int32_t limit,
                std::optional<OrderHistoryCursor> before = std::nullopt,
                bool openOnly = false
            ) const;

            // Сначала блокирует рынок, затем два ордера по возрастанию ID.
            [[nodiscard]]
            std::array<oms::Order, 2> lockForMatching(
                Transaction& tx,
                types::MarketId marketId,
                types::OrderId first,
                types::OrderId second
            ) const;
            [[nodiscard]]
            oms::Order applyFill(
                Transaction& tx,
                types::MarketId marketId,
                types::OrderId id,
                const types::Quantity& amount
            ) const;
            [[nodiscard]]
            oms::Order rest(Transaction& tx, types::MarketId marketId, types::OrderId id) const;

            // Обе стороны исполнения в транзакции OMS. Результат упорядочен по ID.
            [[nodiscard]]
            std::array<oms::Order, 2> applyMatch(
                Transaction& tx,
                types::MarketId marketId,
                types::OrderId first,
                types::OrderId second,
                const types::Quantity& amount
            ) const;

            // Рынок заблокирован. При незавершённом matching требуется восстановление.
            [[nodiscard]]
            bool cancelResting(Transaction& tx, types::MarketId market) const;

            // Владелец берётся из аутентифицированного контекста.
            // Проверить результат до изменения резервов. CancelError не откатывает транзакцию.
            [[nodiscard]]
            std::expected<oms::Order, oms::CancelError> cancel(
                Transaction& tx,
                types::MarketId marketId,
                types::OrderId id,
                types::UserId owner
            ) const;

            // Только для завершения IOC и остановки рынка в OMS.
            [[nodiscard]]
            oms::Order cancelByOms(
                Transaction& tx,
                types::MarketId marketId,
                types::OrderId id
            ) const;
    };
}
