#include "placement.hpp"

#include "db/ledger_repository.hpp"
#include "db/order_repository.hpp"
#include "db/reservation_repository.hpp"
#include "matching/order_book.hpp"
#include "oms/admission.hpp"
#include "oms/market_queue.hpp"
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
        using Preparation = std::variant<PreparedOrder, PlacementError, PendingOrder>;
        using PreparedResult = std::expected<Preparation, Status>;

        Preparation prepare(Transaction& tx, const PlaceOrder& command, bool loadBook) {
            auto accepted = AdmissionService::acceptForPlacement(tx, command);
            if (!accepted) {
                switch (accepted.error()) {
                    case AdmissionError::MarketNotFound:
                        return PlacementError::MarketNotFound;
                    case AdmissionError::InvalidOrder:
                        return PlacementError::InvalidOrder;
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
                auto& book = prepared.initialBook.emplace();
                for (const auto& order : OrderRepository{}.listResting(tx, command.marketId)) {
                    book.add(restingOrder(order));
                }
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
            catch (const std::exception& error) {
                spdlog::error("Placement failed on market {}: {}", market.value(), error.what());
            }
            catch (...) {
                spdlog::error("Unknown placement exception on market {}", market.value());
            }

            finish(Status::CommitUnknown);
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
                        "Order {} failed during {} (database status {})",
                        prepared.order.id.value(),
                        stage,
                        static_cast<int>(status)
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

                    const auto decision =
                        order.type == OrderType::Limit
                            ? book->value().planLimit(restingOrder(order))
                            : book->value().planMarket(marketOrder(), prepared.rules);

                    if (const auto* fill = std::get_if<matching::Fill>(&decision)) {
                        settle(*fill);
                        return;
                    }

                    db.query(
                        [order, reason = std::get<matching::Stop>(decision)](Transaction& tx) {
                            return finishRemainder(tx, order, reason);
                        },
                        [self = shared_from_this()](auto response) {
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
                db.query(
                    [command, loadBook](Transaction& tx) { return prepare(tx, command, loadBook); },
                    [&db, book, result, finish = std::move(finish)](PreparedResult prepared) {
                        startExecution(db, book, result, finish, std::move(prepared));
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
