#include "admission.hpp"

#include "db/account_repository.hpp"
#include "db/order_repository.hpp"
#include "domain/arithmetic.hpp"

#include <optional>
#include <stdexcept>
#include <utility>

namespace exchange::oms {
    namespace {
        database::OrderMarket lockAndValidate(
            database::Transaction& tx,
            const PlaceOrder& command
        ) {
            auto market = database::OrderRepository{}.lockMarket(tx, command.marketId);
            validateOrderAdmission(command, market.status, market.rules);
            return market;
        }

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
        return reserve(tx, command, lockAndValidate(tx, command));
    }

    std::expected<AcceptedOrder, AdmissionError> AdmissionService::acceptForPlacement(
        database::Transaction& tx,
        const PlaceOrder& command
    ) {
        const database::OrderRepository orders;
        std::optional<database::OrderMarket> market;
        try {
            market = lockAndValidate(tx, command);
        }
        catch (const std::out_of_range&) {
            return std::unexpected(AdmissionError::MarketNotFound);
        }
        catch (const std::logic_error&) {
            return std::unexpected(AdmissionError::InvalidOrder);
        }
        catch (const std::overflow_error&) {
            return std::unexpected(AdmissionError::InvalidOrder);
        }

        if (orders.findPending(tx, command.marketId)) {
            return std::unexpected(AdmissionError::PendingOrder);
        }

        return reserve(tx, command, *market);
    }

    std::expected<AcceptedOrder, AdmissionError> AdmissionService::reserve(
        database::Transaction& tx,
        const PlaceOrder& command,
        const database::OrderMarket& market
    ) {
        using database::ReservationRepository;
        const database::OrderRepository orders;

        if (database::AccountRepository::tradingBlocked(
                tx,
                command.userId,
                market.baseAssetId,
                market.quoteAssetId
            )) {
            return std::unexpected(AdmissionError::AccountBlocked);
        }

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

        return AcceptedOrder{std::move(order), std::move(reservation), market.rules};
    }
}
