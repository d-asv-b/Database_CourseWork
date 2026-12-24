#include "admission.hpp"

#include "db/order_repository.hpp"
#include "domain/arithmetic.hpp"

#include <utility>

namespace exchange::oms {
    std::expected<AcceptedOrder, AdmissionError> AdmissionService::accept(
        database::Transaction& tx,
        const PlaceOrder& command
    ) {
        using database::ReservationRepository;

        const database::OrderRepository orders;
        const auto market = orders.lockMarket(tx, command.marketId);
        validateOrderAdmission(command, market.status, market.rules);

        const bool sell = command.side == types::OrderSide::Sell;
        const auto asset = sell ? market.baseAssetId : market.quoteAssetId;
        const auto amount = sell ? types::Amount{command.quantity.value()}
                            : command.type == types::OrderType::Limit
                                ? types::notional(*command.price, command.quantity)
                                : *command.maxQuoteAmount;

        const auto account = ReservationRepository::lockFundedAccount(
            tx,
            command.userId,
            asset,
            amount
        );

        if (!account) {
            return std::unexpected(AdmissionError::InsufficientFunds);
        }

        auto order = orders.insertAccepted(tx, command);
        auto reservation = ReservationRepository::create(tx, *account, order.id, amount);

        return AcceptedOrder{std::move(order), std::move(reservation)};
    }
}
