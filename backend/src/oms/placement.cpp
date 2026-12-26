#include "placement.hpp"

#include "app/metrics.hpp"

#include "db/database.hpp"
#include "db/order_repository.hpp"
#include "db/reservation_repository.hpp"
#include "matching/order_book.hpp"
#include "oms/admission.hpp"
#include "oms/cancellation.hpp"
#include "oms/market_queue.hpp"
#include "oms/recovery.hpp"
#include "oms/settlement.hpp"

#include <exception>
#include <memory>
#include <optional>
#include <stdexcept>
#include <utility>
#include <variant>

#include <spdlog/spdlog.h>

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

        using Output = std::shared_ptr<std::optional<Placement>>;
        using BookSlot = MarketQueue::BookSlot;

        struct PreparedOrder {
                Order order;
                MarketRules rules;
                std::optional<Amount> budget;
                std::optional<matching::OrderBook> initialBook;
        };

        struct PendingOrder {};
        using Preparation = std::variant<PreparedOrder, Order, PlacementError, PendingOrder>;
        using PreparedResult = std::expected<Preparation, Status>;

        matching::OrderBook loadResting(Transaction& tx, MarketId market) {
            matching::OrderBook book;
            for (const auto& order : OrderRepository{}.listResting(tx, market)) {
                book.add(restingOrder(order));
            }
            return book;
        }

        struct RestoredMarket {
                matching::OrderBook book;
                std::optional<PreparedOrder> pending;
        };

        RestoredMarket restoreMarket(Transaction& tx, MarketId id) {
            const OrderRepository orders;
            const auto market = orders.lockMarket(tx, id);
            validateRecoveryState(tx, id, market.status);
            RestoredMarket restored{loadResting(tx, id), {}};
            auto pending = orders.findPending(tx, id);
            if (!pending) {
                return restored;
            }

            std::optional<Amount> budget;
            const bool marketBuy =
                pending->type == OrderType::Market && pending->side == OrderSide::Buy;
            if (marketBuy) {
                budget = ReservationRepository::readForOrder(tx, pending->id).remaining;
            }
            restored.pending = PreparedOrder{std::move(*pending), market.rules, budget, {}};
            return restored;
        }

        Preparation prepare(Transaction& tx, const PlaceOrder& command, bool loadBook) {
            if (command.requestKey) {
                auto previous = OrderRepository::lockRequest(tx, command);
                if (previous) {
                    if (!previous->matches) {
                        return PlacementError::RequestConflict;
                    }
                    return std::move(previous->order);
                }
            }
            auto accepted = AdmissionService::acceptForPlacement(tx, command);
            if (!accepted) {
                switch (accepted.error()) {
                    case AdmissionError::MarketNotFound:
                        return PlacementError::MarketNotFound;
                    case AdmissionError::InvalidOrder:
                        return PlacementError::InvalidOrder;
                    case AdmissionError::AccountBlocked:
                        return PlacementError::AccountBlocked;
                    case AdmissionError::InsufficientFunds:
                        return PlacementError::InsufficientFunds;
                    case AdmissionError::PendingOrder:
                        return PendingOrder{};
                }
                throw std::logic_error("Unknown admission error");
            }

            PreparedOrder prepared{std::move(accepted->order), accepted->rules, {}, {}};
            if (command.maxQuoteAmount) {
                prepared.budget = accepted->reservation.remaining;
            }

            if (loadBook) {
                prepared.initialBook.emplace(loadResting(tx, command.marketId));
            }

            return prepared;
        }

        // После приёма заявки останавливаем рынок до сверки с БД при любом сбое.
        template <typename Work>
        void afterCommit(MarketId market, const Completion& finish, Work work) {
            try {
                work();
                return;
            }
            catch (...) {
                spdlog::error(
                    "Placement failed market={} correlation_id={}",
                    market.value(),
                    metrics::correlationId()
                );
            }

            finish(Status::CommitUnknown);
        }

        bool shouldRest(const Order& order, matching::Stop reason) {
            return order.type == OrderType::Limit && reason != matching::Stop::SelfTrade;
        }

        Order finishRemainder(Transaction& tx, const Order& order, matching::Stop reason) {
            const OrderRepository orders;
            if (shouldRest(order, reason)) {
                return orders.rest(tx, order.marketId, order.id);
            }

            auto canceled = orders.cancelByOms(tx, order.marketId, order.id);
            releaseRemainder(tx, order.id);
            return canceled;
        }

        struct Execution : std::enable_shared_from_this<Execution> {
                Database& db;
                Completion finish;
                Output result;
                BookSlot book;
                PreparedOrder prepared;

                Execution(
                    Database& database,
                    Completion done,
                    Output output,
                    BookSlot slot,
                    PreparedOrder order
                )
                    : db(database),
                      finish(std::move(done)),
                      result(std::move(output)),
                      book(std::move(slot)),
                      prepared(std::move(order)) {
                    if (prepared.initialBook) {
                        book->emplace(std::move(*prepared.initialBook));
                    }
                }

                void complete(Order order) {
                    result->emplace(std::move(order));
                    finish(Status::OK);
                }

                void reconcileFinalization(const Order& order, matching::Stop reason) {
                    const auto expected =
                        shouldRest(order, reason) ? order.afterRest() : order.afterCancel();
                    db.query(
                        [order, expected](Transaction& tx) -> std::optional<Order> {
                            const OrderRepository orders;
                            const auto market = orders.lockMarket(tx, order.marketId);
                            auto stored = orders.find(tx, order.id);
                            if (!stored) {
                                return std::nullopt;
                            }
                            const auto& progress = stored->progress;
                            const bool matches =
                                progress.status == expected.status &&
                                progress.filledQuantity == expected.filledQuantity &&
                                progress.matchingPending == expected.matchingPending;
                            if (!matches) {
                                return std::nullopt;
                            }

                            validateRecoveryState(tx, order.marketId, market.status);
                            return stored;
                        },
                        [self = shared_from_this()](auto confirmed) {
                            if (!confirmed || !*confirmed) {
                                self->fail("finalization reconciliation", Status::CommitUnknown);
                                return;
                            }
                            self->finalized(std::move(**confirmed));
                        }
                    );
                }

                void finalized(std::expected<Order, Status> response) {
                    if (!response) {
                        fail("finalization", response.error());
                        return;
                    }

                    afterCommit(prepared.order.marketId, finish, [&] {
                        if (response->isActive()) {
                            book->value().add(restingOrder(*response));
                        }

                        complete(std::move(*response));
                    });
                }

                void fail(const char* stage, Status status) {
                    spdlog::error(
                        "Order {} failed during {} status={} correlation_id={}",
                        prepared.order.id.value(),
                        stage,
                        metrics::statusName(status),
                        metrics::correlationId()
                    );
                    finish(Status::CommitUnknown);
                }

                matching::MarketOrder marketOrder() const {
                    const auto& order = prepared.order;
                    return {order.id, order.userId, order.side, order.remaining(), prepared.budget};
                }

                void applyCommitted(const matching::Fill& fill, Order taker) {
                    if (prepared.order.type == OrderType::Limit) {
                        auto limit = restingOrder(prepared.order);
                        book->value().applyCommitted(limit, fill);
                    }
                    else {
                        auto market = marketOrder();
                        book->value().applyCommitted(market, fill, prepared.rules);
                        prepared.budget = market.budget;
                    }

                    prepared.order = std::move(taker);
                }

                void step() {
                    const auto& order = prepared.order;
                    if (!order.progress.matchingPending) {
                        complete(std::move(prepared.order));
                        return;
                    }

                    const auto started = metrics::Clock::now();
                    const auto decision =
                        order.type == OrderType::Limit
                            ? book->value().planLimit(restingOrder(order))
                            : book->value().planMarket(marketOrder(), prepared.rules);

                    metrics::observe(metrics::Stage::Matching, metrics::Clock::now() - started);
                    if (const auto* fill = std::get_if<matching::Fill>(&decision)) {
                        settle(*fill);
                        return;
                    }

                    const auto reason = std::get<matching::Stop>(decision);
                    db.query(
                        [order, reason](Transaction& tx) {
                            return finishRemainder(tx, order, reason);
                        },
                        [self = shared_from_this(), order, reason](auto response) {
                            if (!response && response.error() == Status::CommitUnknown) {
                                afterCommit(order.marketId, self->finish, [&] {
                                    self->reconcileFinalization(order, reason);
                                });
                                return;
                            }
                            self->finalized(std::move(response));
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
                                self->fail("settlement", settled.error());
                                return;
                            }

                            afterCommit(self->prepared.order.marketId, self->finish, [&] {
                                self->applyCommitted(fill, std::move(settled->taker));
                                self->step();
                            });
                        }
                    );
                }
        };

        void startExecution(
            Database& db,
            BookSlot book,
            Output result,
            Completion finish,
            PreparedResult prepared
        ) {
            if (!prepared) {
                finish(prepared.error());
                return;
            }

            if (std::holds_alternative<PendingOrder>(*prepared)) {
                finish(Status::CommitUnknown);
                return;
            }

            if (const auto* error = std::get_if<PlacementError>(&*prepared)) {
                result->emplace(std::unexpected(*error));
                finish(Status::OK);
                return;
            }

            if (auto* replay = std::get_if<Order>(&*prepared)) {
                result->emplace(std::move(*replay));
                finish(Status::OK);
                return;
            }

            auto& accepted = std::get<PreparedOrder>(*prepared);
            afterCommit(accepted.order.marketId, finish, [&] {
                auto execution = std::make_shared<Execution>(
                    db,
                    finish,
                    result,
                    std::move(book),
                    std::move(accepted)
                );
                execution->step();
            });
        }
        void reconcileAdmission(
            Database& db,
            MarketId market,
            OrderId id,
            BookSlot book,
            Output result,
            Completion finish
        ) {
            db.query(
                [market, id](Transaction& tx) {
                    auto restored = restoreMarket(tx, market);
                    if (restored.pending && restored.pending->order.id == id) {
                        restored.pending->initialBook.emplace(std::move(restored.book));
                        return PreparedResult{std::move(*restored.pending)};
                    }

                    const auto stored = OrderRepository{}.find(tx, id);
                    if (!stored && !restored.pending) {
                        return PreparedResult{std::unexpected(Status::Retryable)};
                    }
                    return PreparedResult{std::unexpected(Status::CommitUnknown)};
                },
                [&db, book, result, finish = std::move(finish)](auto confirmed) {
                    if (!confirmed) {
                        finish(Status::CommitUnknown);
                        return;
                    }
                    startExecution(db, book, result, finish, std::move(*confirmed));
                }
            );
        }
    }

    void placeOrder(
        database::Database& db,
        MarketQueue& queue,
        PlaceOrder command,
        std::function<void(PlacementResult)> done
    ) {
        auto result = std::make_shared<std::optional<Placement>>();

        queue.submitWithBook(
            command.marketId,
            [&db, command, result](BookSlot book, Completion finish) {
                const bool loadBook = !book->has_value();
                auto assigned = std::make_shared<std::optional<OrderId>>();
                db.query(
                    [command, loadBook, assigned](Transaction& tx) {
                        auto prepared = prepare(tx, command, loadBook);
                        if (const auto* order = std::get_if<PreparedOrder>(&prepared)) {
                            assigned->emplace(order->order.id);
                        }
                        return prepared;
                    },
                    [&db,
                     market = command.marketId,
                     book,
                     result,
                     assigned,
                     finish = std::move(finish)](PreparedResult prepared) {
                        const bool uncertain =
                            !prepared && prepared.error() == Status::CommitUnknown;
                        if (uncertain && *assigned) {
                            afterCommit(market, finish, [&] {
                                reconcileAdmission(db, market, **assigned, book, result, finish);
                            });
                            return;
                        }
                        startExecution(db, book, result, finish, std::move(prepared));
                    }
                );
            },
            [result, started = metrics::Clock::now(), done = std::move(done)](Status status) {
                auto outcome = metrics::outcome(status);
                if (status == Status::OK && !result->value()) {
                    outcome = metrics::Outcome::Rejected;
                }
                metrics::observe(
                    metrics::Stage::Placement,
                    metrics::Clock::now() - started,
                    outcome
                );
                if (status == Status::OK) {
                    done(std::move(result->value()));
                }
                else {
                    done(std::unexpected(status));
                }
            }
        );
    }

    void recoverMarket(Database& db, MarketQueue& queue, MarketId market, Completion done) {
        queue.submitRecovery(
            market,
            [&db, market](BookSlot book, Completion finish) {
                db.query(
                    [market](Transaction& tx) { return restoreMarket(tx, market); },
                    [&db, market, book, finish = std::move(finish)](auto restored) {
                        if (!restored) {
                            finish(Status::CommitUnknown);
                            return;
                        }

                        afterCommit(market, finish, [&] {
                            book->emplace(std::move(restored->book));
                            if (!restored->pending) {
                                finish(Status::OK);
                                return;
                            }

                            auto result = std::make_shared<std::optional<Placement>>();
                            auto execution = std::make_shared<Execution>(
                                db,
                                finish,
                                std::move(result),
                                book,
                                std::move(*restored->pending)
                            );
                            execution->step();
                        });
                    }
                );
            },
            std::move(done)
        );
    }
}
