#include "placement.hpp"

#include "db/ledger_repository.hpp"
#include "db/order_repository.hpp"
#include "db/reservation_repository.hpp"
#include "matching/order_book.hpp"
#include "oms/admission.hpp"
#include "oms/market_queue.hpp"
#include "oms/settlement.hpp"

#include <memory>
#include <optional>
#include <stdexcept>
#include <utility>
#include <variant>

namespace exchange::oms {
    namespace {
        using namespace types;
        using namespace database;

        matching::LimitOrder restingOrder(const Order& order) {
            return {
                order.id,
                order.userId,
                order.side,
                order.price.value(),
                order.remaining(),
                order.createdAt
            };
        }

        struct PreparedOrder {
                Order order;
                MarketRules rules;
                matching::OrderBook book;
                std::optional<Amount> budget;
        };

        // Пустой результат означает, что предыдущая команда осталась незавершённой.
        using Preparation = std::optional<std::expected<PreparedOrder, PlacementError>>;

        Preparation prepare(Transaction& tx, const PlaceOrder& command) {
            const OrderRepository orders;
            std::optional<OrderMarket> market;
            try {
                market = orders.lockMarket(tx, command.marketId);
                validateOrderAdmission(command, market->status, market->rules);
            }
            catch (const std::out_of_range&) {
                return std::unexpected(PlacementError::MarketNotFound);
            }
            catch (const std::logic_error&) {
                return std::unexpected(PlacementError::InvalidOrder);
            }
            catch (const std::overflow_error&) {
                return std::unexpected(PlacementError::InvalidOrder);
            }

            if (orders.findPending(tx, command.marketId)) {
                return std::nullopt;
            }

            auto accepted = AdmissionService::accept(tx, command);
            if (!accepted) {
                return std::unexpected(PlacementError::InsufficientFunds);
            }

            PreparedOrder prepared{std::move(accepted->order), market->rules, {}, std::nullopt};
            if (command.maxQuoteAmount) {
                prepared.budget = accepted->reservation.remaining;
            }
            for (const auto& order : orders.listResting(tx, command.marketId)) {
                prepared.book.add(restingOrder(order));
            }
            return prepared;
        }

        Order finishRemainder(Transaction& tx, const Order& order, matching::Stop reason) {
            const OrderRepository orders;
            if (order.type == OrderType::Limit && reason != matching::Stop::SelfTrade) {
                return orders.rest(tx, order.marketId, order.id);
            }

            auto canceled = orders.cancelByOms(tx, order.marketId, order.id);
            const auto reserve = ReservationRepository::readForOrder(tx, order.id);
            if (!LedgerRepository::lockAccount(tx, reserve.account)) {
                throw std::logic_error("Reservation account is missing");
            }
            (void)ReservationRepository::release(tx, ReservationRepository::lock(tx, order.id));
            return canceled;
        }

        struct Execution : std::enable_shared_from_this<Execution> {
                Database& db;
                Completion finish;
                std::shared_ptr<std::optional<Placement>> result;
                PreparedOrder prepared;

                Execution(
                    Database& database,
                    Completion done,
                    std::shared_ptr<std::optional<Placement>> output,
                    PreparedOrder order
                )
                    : db(database),
                      finish(std::move(done)),
                      result(std::move(output)),
                      prepared(std::move(order)) {}

                void complete(Order order) {
                    result->emplace(std::move(order));
                    finish(Status::OK);
                }

                void advance() {
                    try {
                        step();
                    }
                    catch (...) {
                        finish(Status::CommitUnknown);
                    }
                }

                void step() {
                    const auto& order = prepared.order;
                    if (!order.progress.matchingPending) {
                        complete(std::move(prepared.order));
                        return;
                    }

                    matching::Decision decision = order.type == OrderType::Limit
                                                      ? prepared.book.planLimit(restingOrder(order))
                                                      : prepared.book.planMarket(
                                                            {order.id,
                                                             order.userId,
                                                             order.side,
                                                             order.remaining(),
                                                             prepared.budget},
                                                            prepared.rules
                                                        );
                    if (const auto* fill = std::get_if<matching::Fill>(&decision)) {
                        settle(*fill);
                        return;
                    }

                    db.query(
                        [order, reason = std::get<matching::Stop>(decision)](Transaction& tx) {
                            return finishRemainder(tx, order, reason);
                        },
                        [self = shared_from_this()](auto finalized) {
                            if (finalized) {
                                self->complete(std::move(*finalized));
                            }
                            else {
                                self->finish(Status::CommitUnknown);
                            }
                        }
                    );
                }

                void settle(const matching::Fill& fill) {
                    SettlementService::settleCommitted(
                        db,
                        prepared.order.marketId,
                        fill,
                        [self = shared_from_this(), fill](SettlementService::Result settled) {
                            if (!settled) {
                                self->finish(Status::CommitUnknown);
                                return;
                            }

                            try {
                                auto& state = self->prepared;
                                state.book.cancel(fill.maker);
                                if (settled->maker.isActive()) {
                                    state.book.add(restingOrder(settled->maker));
                                }
                                if (state.budget) {
                                    *state.budget -= fill.amount;
                                }
                                state.order = std::move(settled->taker);
                                self->advance();
                            }
                            catch (...) {
                                self->finish(Status::CommitUnknown);
                            }
                        }
                    );
                }
        };
    }

    void placeOrder(
        database::Database& db,
        MarketQueue& queue,
        PlaceOrder command,
        std::function<void(PlacementResult)> done
    ) {
        auto result = std::make_shared<std::optional<Placement>>();
        queue.submit(
            command.marketId,
            [&db, command, result](Completion finish) {
                db.query(
                    [command](Transaction& tx) { return prepare(tx, command); },
                    [&db, result, finish = std::move(finish)](auto prepared) {
                        if (!prepared) {
                            finish(prepared.error());
                            return;
                        }
                        if (!*prepared) {
                            finish(Status::CommitUnknown);
                            return;
                        }
                        if (!**prepared) {
                            result->emplace(std::unexpected((**prepared).error()));
                            finish(Status::OK);
                            return;
                        }

                        try {
                            auto execution = std::make_shared<Execution>(
                                db,
                                finish,
                                result,
                                std::move(***prepared)
                            );
                            execution->advance();
                        }
                        catch (...) {
                            finish(Status::CommitUnknown);
                        }
                    }
                );
            },
            [result, done = std::move(done)](Status status) {
                if (status == Status::OK) {
                    done(std::move(result->value()));
                }
                else {
                    done(std::unexpected(status));
                }
            }
        );
    }
}
