#include "admission.hpp"

#include "db/order_repository.hpp"
#include "domain/arithmetic.hpp"

#include <utility>

namespace exchange::oms {
    namespace {
        types::Amount calculateReservationAmount(const PlaceOrder& command) {
            if (command.side == types::OrderSide::Sell) {
                return types::Amount{command.quantity.value()};
            }

            if (command.type == types::OrderType::Limit) {
                return types::notional(*command.price, command.quantity);
            }

            return *command.maxQuoteAmount;
        }
    }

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
        const auto amount = calculateReservationAmount(command);

        const auto account =
            ReservationRepository::lockFundedAccount(tx, command.userId, asset, amount);

        if (!account) {
            return std::unexpected(AdmissionError::InsufficientFunds);
        }

        auto order = orders.insertAccepted(tx, command);
        auto reservation = ReservationRepository::create(tx, *account, order.id, amount);

        return AcceptedOrder{std::move(order), std::move(reservation)};
    }
}
