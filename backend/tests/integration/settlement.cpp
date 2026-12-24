#include "oms/settlement.hpp"
#include "app/metrics.hpp"
#include "matching/order_book.hpp"
#include "oms/market_queue.hpp"
#include "oms/placement.hpp"
#include "oms/recovery.hpp"
#include "order_fixture.hpp"
#include "transfers/transfer_service.hpp"
#include <spdlog/sinks/ostream_sink.h>
#include <spdlog/spdlog.h>
#include <sstream>

#include <array>
#include <chrono>
#include <future>
#include <memory>
#include <optional>
#include <stdexcept>

#include <catch2/catch_test_macros.hpp>

using namespace exchange;
using namespace exchange::types;
using namespace exchange::test::orders;
using database::Transaction;
using oms::AdmissionService;
using oms::SettlementService;

namespace {
    struct SimulatedFailure {};

    struct SettlementOrders {
            OrderId ask;
            std::optional<OrderId> secondAsk;
            OrderId bid;
    };

    void fundAccounts(Transaction& tx) {
        static constexpr auto query = R"sql(
            UPDATE accounts SET balance = CASE WHEN id = -1 THEN 1000 ELSE 0.02 END
            WHERE id IN (-1, -2)
        )sql";
        tx.exec(query);
    }

    SettlementOrders setupSettlement(
        Fixture& fixture,
        bool partial,
        bool market = false,
        const char* marketBudget = "315"
    ) {
        return fixture.run([&, partial, market, marketBudget](Transaction& tx) {
            fundAccounts(tx);

            auto ask = limit();
            ask.price = price("30000");
            ask.quantity = quantity(partial ? "0.01" : "0.02");
            const auto first = AdmissionService::accept(tx, ask).value().order.id;
            (void)fixture.orders.rest(tx, activeMarket, first);
            std::optional<OrderId> second;
            if (partial) {
                ask.price = price("30100");
                second = AdmissionService::accept(tx, ask).value().order.id;
                (void)fixture.orders.rest(tx, activeMarket, *second);
            }

            oms::PlaceOrder bid{
                buyer,
                activeMarket,
                OrderSide::Buy,
                OrderType::Limit,
                quantity(partial ? "0.025" : "0.02"),
                price("30100"),
                std::nullopt
            };
            if (market) {
                bid.type = OrderType::Market;
                bid.price.reset();
                bid.maxQuoteAmount = budget(marketBudget);
            }
            return SettlementOrders{
                first,
                second,
                AdmissionService::accept(tx, bid).value().order.id
            };
        });
    }

    matching::Fill fillAt(OrderId maker, OrderId taker, const char* rate, const char* volume) {
        const auto executionPrice = price(rate);
        const auto executionQuantity = quantity(volume);
        return {
            maker,
            taker,
            executionPrice,
            executionQuantity,
            notional(executionPrice, executionQuantity)
        };
    }

    void checkBuyer(Fixture& fixture, OrderId bid, const char* balance, const char* reserved) {
        CHECK(fixture.run([&](Transaction& tx) {
            static constexpr auto query = R"sql(
                SELECT a.balance = $2 AND r.remaining_amount = $3
                FROM reservations r JOIN accounts a ON a.id = r.account_id
                WHERE r.order_id = $1
            )sql";
            return tx.exec(query, pqxx::params{bid, budget(balance), budget(reserved)})
                .one_row()[0]
                .as<bool>();
        }));
    }

    void checkLedger(Fixture& fixture, int tradeCount) {
        CHECK(fixture.run([tradeCount](Transaction& tx) {
            static constexpr auto query = R"sql(
                SELECT (SELECT count(*) FROM trades) = $1::integer
                    AND (SELECT count(*) FROM ledger_transactions WHERE type = 'TRADE') = $1
                    AND (SELECT count(*) FROM ledger_entries) = 4 * $1
                    AND NOT EXISTS (
                        SELECT 1
                        FROM ledger_entries e JOIN accounts a ON a.id = e.account_id
                        GROUP BY e.transaction_id, a.asset_id
                        HAVING SUM(e.amount) <> 0 OR COUNT(*) <> 2
                    )
                    AND NOT EXISTS (
                        SELECT 1 FROM accounts a
                        WHERE a.balance <> CASE
                            WHEN a.user_id = -1 AND a.asset_id = -2 THEN 1000
                            WHEN a.user_id = -2 AND a.asset_id = -1 THEN 0.02
                            ELSE 0 END + COALESCE((
                                SELECT SUM(e.amount) FROM ledger_entries e WHERE e.account_id = a.id
                            ), 0)
                    )
            )sql";
            return tx.exec(query, pqxx::params{tradeCount}).one_row()[0].as<bool>();
        }));
    }
}

TEST_CASE(
    "Settlement releases LIMIT BUY price improvement with four balanced entries",
    "[postgres]"
) {
    Fixture fixture;
    const auto setup = setupSettlement(fixture, false);
    checkBuyer(fixture, setup.bid, "1000", "602");
    const auto fill = fillAt(setup.ask, setup.bid, "30000", "0.02");
    const auto result = fixture.run([&](Transaction& tx) {
        return SettlementService::settle(tx, activeMarket, fill);
    });
    CHECK(result.maker.id == setup.ask);
    CHECK(result.taker.id == setup.bid);
    CHECK(result.taker.progress.status == OrderStatus::Filled);
    CHECK(result.maker.progress.status == OrderStatus::Filled);
    checkBuyer(fixture, setup.bid, "400", "0");
    checkLedger(fixture, 1);

    CHECK_THROWS_AS(
        fixture.run([&](Transaction& tx) {
            return SettlementService::settle(tx, activeMarket, fill);
        }),
        std::domain_error
    );
    checkBuyer(fixture, setup.bid, "400", "0");
    checkLedger(fixture, 1);
}

TEST_CASE("Partial settlement preserves the LIMIT BUY remainder at the limit price", "[postgres]") {
    Fixture fixture;
    const auto setup = setupSettlement(fixture, true);
    checkBuyer(fixture, setup.bid, "1000", "752.5");
    const auto execute = [&](OrderId ask, const char* rate) {
        return fixture.run([&](Transaction& tx) {
            return SettlementService::settle(
                tx,
                activeMarket,
                fillAt(ask, setup.bid, rate, "0.01")
            );
        });
    };
    (void)execute(setup.ask, "30000");
    checkBuyer(fixture, setup.bid, "700", "451.50");
    REQUIRE(setup.secondAsk.has_value());
    const auto second = execute(*setup.secondAsk, "30100");
    CHECK(second.taker.remaining() == quantity("0.005"));
    CHECK(second.taker.progress.status == OrderStatus::PartiallyFilled);
    checkBuyer(fixture, setup.bid, "399", "150.50");
    checkLedger(fixture, 2);
}

TEST_CASE(
    "MARKET BUY closes its pending remainder when the budget cannot buy a step",
    "[postgres]"
) {
    Fixture fixture;
    const auto setup = setupSettlement(fixture, false, true);
    const auto result = fixture.run([&](Transaction& tx) {
        return SettlementService::settle(
            tx,
            activeMarket,
            fillAt(setup.ask, setup.bid, "30000", "0.01")
        );
    });
    CHECK(result.taker.progress.status == OrderStatus::Canceled);
    CHECK_FALSE(result.taker.progress.matchingPending);
    CHECK(result.taker.remaining() == quantity("0.01"));
    CHECK(result.maker.remaining() == quantity("0.01"));
    checkBuyer(fixture, setup.bid, "700", "0");
    checkLedger(fixture, 1);
}

TEST_CASE("A resting BUY settles at its own price against a SELL taker", "[postgres]") {
    Fixture fixture;
    const auto bid = fixture.run([&](Transaction& tx) {
        fundAccounts(tx);
        auto command = limit(buyer);
        command.side = OrderSide::Buy;
        command.price = price("30100");
        command.quantity = quantity("0.02");

        const auto id = acceptOrder(tx, command).id;
        (void)fixture.orders.rest(tx, activeMarket, id);
        return id;
    });

    auto sell = limit();
    sell.price = price("30000");

    SECTION("The maker retains collateral for the unfilled quantity") {
        const auto ask = fixture.run([&](Transaction& tx) { return acceptOrder(tx, sell).id; });
        const auto result = fixture.run([&](Transaction& tx) {
            return SettlementService::settle(tx, activeMarket, fillAt(bid, ask, "30100", "0.01"));
        });

        CHECK(result.maker.id == bid);
        CHECK(result.maker.progress.status == OrderStatus::PartiallyFilled);
        CHECK_FALSE(result.maker.progress.matchingPending);
        CHECK(result.maker.remaining() == quantity("0.01"));
        CHECK(result.taker.id == ask);
        CHECK(result.taker.progress.status == OrderStatus::Filled);
        checkBuyer(fixture, bid, "699", "301");
        checkLedger(fixture, 1);
    }

    SECTION("The maker price is below the SELL limit") {
        sell.price = price("30200");
        const auto ask = fixture.run([&](Transaction& tx) { return acceptOrder(tx, sell).id; });
        CHECK_THROWS_AS(
            fixture.run([&](Transaction& tx) {
                return SettlementService::settle(
                    tx,
                    activeMarket,
                    fillAt(bid, ask, "30100", "0.01")
                );
            }),
            std::domain_error
        );
        checkBuyer(fixture, bid, "1000", "602");
        checkLedger(fixture, 0);
    }
}

TEST_CASE("Settlement rejects orders from the same owner", "[postgres]") {
    Fixture fixture;
    const auto fill = fixture.run([&](Transaction& tx) {
        static constexpr auto query = R"sql(
            INSERT INTO accounts (user_id, asset_id, account_type, balance)
            VALUES (-2, -2, 'USER', 1)
        )sql";
        tx.exec(query);
        const auto ask = acceptOrder(tx, limit()).id;
        (void)fixture.orders.rest(tx, activeMarket, ask);

        auto command = limit();
        command.side = OrderSide::Buy;
        const auto bid = acceptOrder(tx, command).id;
        return fillAt(ask, bid, "10", "0.01");
    });

    CHECK_THROWS_AS(
        fixture.run([&](Transaction& tx) {
            return SettlementService::settle(tx, activeMarket, fill);
        }),
        std::domain_error
    );
    checkBuyer(fixture, fill.taker, "1", "0.1");
    CHECK(fixture.run([](Transaction& tx) {
        constexpr auto query = "SELECT NOT EXISTS (SELECT FROM trades)";
        return tx.exec(query).one_row()[0].as<bool>();
    }));
}

TEST_CASE(
    "A settlement failure rolls back the trade, orders, reserves and balances",
    "[postgres]"
) {
    Fixture fixture;
    const auto setup = setupSettlement(fixture, false);
    auto fill = fillAt(setup.ask, setup.bid, "30000", "0.02");
    SECTION("Mismatched maker price") {
        fill = fillAt(setup.ask, setup.bid, "30001", "0.02");
        CHECK_THROWS_AS(
            fixture.run([&](Transaction& tx) {
                return SettlementService::settle(tx, activeMarket, fill);
            }),
            std::domain_error
        );
    }

    SECTION("Execution amount does not equal price times quantity") {
        fill.amount = budget("601");
        CHECK_THROWS_AS(
            fixture.run([&](Transaction& tx) {
                return SettlementService::settle(tx, activeMarket, fill);
            }),
            std::invalid_argument
        );
    }

    SECTION("Ledger rejects insufficient funds after trade insertion") {
        bool tradeInserted = false;
        CHECK_THROWS_AS(
            fixture.run([&](Transaction& tx) {
                // Имитируем расхождение баланса с уже созданным резервом.
                constexpr auto updateBalance = "UPDATE accounts SET balance = 599 WHERE id = -1";
                tx.exec(updateBalance);

                try {
                    return SettlementService::settle(tx, activeMarket, fill);
                }
                catch (const std::domain_error&) {
                    constexpr auto query = "SELECT count(*) = 1 FROM trades";
                    tradeInserted = tx.exec(query).one_row()[0].as<bool>();
                    throw;
                }
            }),
            std::domain_error
        );
        CHECK(tradeInserted);
    }

    SECTION("Failure after writing the entire settlement") {
        CHECK_THROWS_AS(
            fixture.run([&](Transaction& tx) -> bool {
                (void)SettlementService::settle(tx, activeMarket, fill);
                throw SimulatedFailure{};
            }),
            SimulatedFailure
        );
    }

    checkBuyer(fixture, setup.bid, "1000", "602");
    checkLedger(fixture, 0);
    CHECK(fixture.run([](Transaction& tx) {
        constexpr auto query = R"sql(
            SELECT count(*) = 2 AND bool_and(status = 'OPEN' AND filled_quantity = 0)
            FROM orders
        )sql";
        return tx.exec(query).one_row()[0].as<bool>();
    }));
    CHECK(fixture.run([](Transaction& tx) {
        constexpr auto query = R"sql(
            SELECT count(*) = 2 AND bool_and(status = 'ACTIVE' AND remaining_amount = amount)
            FROM reservations
        )sql";
        return tx.exec(query).one_row()[0].as<bool>();
    }));
}

TEST_CASE("One market command owns admission and two separately committed fills", "[postgres]") {
    using database::Status;
    using namespace std::chrono_literals;

    Fixture fixture;
    const auto makers = fixture.run([&](Transaction& tx) {
        fundAccounts(tx);
        auto ask = limit();
        ask.quantity = quantity("0.01");
        ask.price = price("30000");
        const auto first = acceptOrder(tx, ask);
        (void)fixture.orders.rest(tx, activeMarket, first.id);
        ask.price = price("30100");
        const auto second = acceptOrder(tx, ask);
        (void)fixture.orders.rest(tx, activeMarket, second.id);
        return std::array{first, second};
    });
    database::Database db(fixture.scopedConfig(), 1);
    db.connect();
    oms::MarketQueue queue(8, 10s);

    using Admission = std::expected<oms::AcceptedOrder, oms::AdmissionError>;
    struct Started {
            Admission accepted;
            database::Completion finish;
    };
    auto place = std::make_shared<std::promise<Started>>();
    auto placed = place->get_future();
    auto finished = std::make_shared<std::promise<Status>>();
    auto finishedResult = finished->get_future();
    queue.submit(
        activeMarket,
        [&db, place](database::Completion finish) {
            db.query(
                [](Transaction& tx) {
                    return AdmissionService::accept(
                        tx,
                        {buyer,
                         activeMarket,
                         OrderSide::Buy,
                         OrderType::Limit,
                         quantity("0.02"),
                         price("30100"),
                         std::nullopt}
                    );
                },
                [place,
                 finish = std::move(finish)](std::expected<Admission, Status> result) mutable {
                    if (result) {
                        place->set_value({std::move(*result), std::move(finish)});
                    }
                    else {
                        finish(result.error());
                    }
                }
            );
        },
        [finished](Status status) { finished->set_value(status); }
    );
    REQUIRE(placed.wait_for(5s) == std::future_status::ready);
    auto command = placed.get();
    REQUIRE(command.accepted);
    CHECK(command.accepted->order.createdAt >= makers[1].createdAt);
    CHECK(command.accepted->order.id > makers[1].id);

    auto after = std::make_shared<std::promise<std::expected<int, Status>>>();
    auto afterResult = after->get_future();
    queue.query(
        db,
        activeMarket,
        [](Transaction& tx) {
            const database::OrderRepository orders;
            (void)orders.lockMarket(tx, activeMarket);
            constexpr auto query = "SELECT count(*) FROM trades";
            return tx.exec(query).one_row_ref()[0].as<int>();
        },
        [after](auto result) { after->set_value(std::move(result)); }
    );

    auto other = std::make_shared<std::promise<std::expected<MarketStatus, Status>>>();
    auto otherResult = other->get_future();
    queue.query(
        db,
        inactiveMarket,
        [](Transaction& tx) {
            return database::OrderRepository{}.lockMarket(tx, inactiveMarket).status;
        },
        [other](auto result) { other->set_value(std::move(result)); }
    );
    REQUIRE(otherResult.wait_for(5s) == std::future_status::ready);
    CHECK(otherResult.get() == MarketStatus::Inactive);
    CHECK(afterResult.wait_for(0ms) == std::future_status::timeout);

    const auto runFill = [&](matching::Fill fill) {
        auto result = std::make_shared<std::promise<SettlementService::Result>>();
        auto pending = result->get_future();
        SettlementService::settleCommitted(db, activeMarket, fill, [result](auto value) {
            result->set_value(std::move(value));
        });
        REQUIRE(pending.wait_for(5s) == std::future_status::ready);
        return pending.get();
    };

    // Подменяем только ответ о фиксации. Сверка читает фактические записи PostgreSQL.
    const auto lostReply = [&](matching::Fill fill) {
        auto result = std::make_shared<std::promise<SettlementService::Result>>();
        auto pending = result->get_future();
        SettlementService::resolveCommit(
            db,
            activeMarket,
            fill,
            std::unexpected(Status::CommitUnknown),
            [result](auto value) { result->set_value(std::move(value)); }
        );
        REQUIRE(pending.wait_for(5s) == std::future_status::ready);
        return pending.get();
    };

    const auto taker = command.accepted->order.id;
    const auto first = fillAt(makers[0].id, taker, "30000", "0.01");
    const auto second = fillAt(makers[1].id, taker, "30100", "0.01");
    const auto settled = runFill(first);
    REQUIRE(settled);
    CHECK(afterResult.wait_for(0ms) == std::future_status::timeout);

    const auto observed = lostReply(first);
    REQUIRE(observed);
    CHECK(observed->tradeId == settled->tradeId);
    CHECK(observed->taker.progress.status == OrderStatus::PartiallyFilled);
    checkLedger(fixture, 1);

    SECTION("An unconfirmed second fill pauses the market without retrying") {
        const auto absent = lostReply(second);
        REQUIRE_FALSE(absent);
        REQUIRE(absent.error() == Status::CommitUnknown);
        command.finish(absent.error());

        REQUIRE(finishedResult.wait_for(5s) == std::future_status::ready);
        CHECK(finishedResult.get() == Status::CommitUnknown);
        REQUIRE(afterResult.wait_for(5s) == std::future_status::ready);
        const auto blocked = afterResult.get();
        REQUIRE_FALSE(blocked);
        CHECK(blocked.error() == Status::Unavailable);
        checkLedger(fixture, 1);
        return;
    }

    SECTION("A confirmed first fill allows the second fill") {
        REQUIRE(runFill(second));
        command.finish(Status::OK);
        REQUIRE(finishedResult.wait_for(5s) == std::future_status::ready);
        CHECK(finishedResult.get() == Status::OK);
        REQUIRE(afterResult.wait_for(5s) == std::future_status::ready);
        CHECK(afterResult.get() == 2);
        checkLedger(fixture, 2);
    }
}

TEST_CASE("Startup resumes saved orders without repeating committed fills", "[postgres]") {
    using namespace std::chrono_literals;
    Fixture fixture;
    bool previousFill = false;
    bool marketOrder = false;

    SECTION("Restart after admission") {}
    SECTION("Restart after a partial fill") {
        previousFill = true;
    }
    SECTION("Restart after a MARKET fill and before IOC cancellation") {
        previousFill = true;
        marketOrder = true;
    }

    auto setup = setupSettlement(fixture, true, marketOrder, "335");
    if (previousFill) {
        const auto settled = fixture.run([&](Transaction& tx) {
            if (marketOrder) {
                // На второй цене бюджета хватает на шаг, но встречный ордер уже отменён.
                const auto canceled =
                    fixture.orders.cancelByOms(tx, activeMarket, *setup.secondAsk);
                (void)database::ReservationRepository::release(
                    tx,
                    database::ReservationRepository::lock(tx, canceled.id)
                );
            }
            return SettlementService::settle(
                tx,
                activeMarket,
                fillAt(setup.ask, setup.bid, "30000", "0.01")
            );
        });
        REQUIRE(settled.taker.progress.matchingPending);
    }

    const auto recover = [&] {
        database::Database db(fixture.scopedConfig(), 2);
        db.connect();
        oms::MarketQueue queue(1, 5s);
        oms::recoverMarkets(db, queue);
        auto bookReady = std::make_shared<std::promise<bool>>();
        auto bookResult = bookReady->get_future();
        queue.submitWithBook(
            activeMarket,
            [bookReady, marketOrder, id = setup.bid](auto book, database::Completion finish) {
                bool correct = book->has_value();
                if (correct) {
                    const bool resting = book->value().find(id) != nullptr;
                    correct = resting != marketOrder;
                }
                bookReady->set_value(correct);
                finish(database::Status::OK);
            },
            [bookReady](auto status) {
                if (status != database::Status::OK) {
                    bookReady->set_value(false);
                }
            }
        );
        REQUIRE(bookResult.wait_for(5s) == std::future_status::ready);
        CHECK(bookResult.get());
        queue.stop();
        queue.waitIdle();
    };

    for (int attempt = 0; attempt < 2; ++attempt) {
        recover();
        const auto order =
            fixture.run([&](Transaction& tx) { return fixture.orders.find(tx, setup.bid); });
        REQUIRE(order);
        CHECK_FALSE(order->progress.matchingPending);
        if (marketOrder) {
            CHECK(order->progress.status == OrderStatus::Canceled);
            CHECK(order->progress.filledQuantity == quantity("0.01"));
            checkBuyer(fixture, setup.bid, "700", "0");
            checkLedger(fixture, 1);
        }
        else {
            CHECK(order->progress.status == OrderStatus::PartiallyFilled);
            CHECK(order->remaining() == quantity("0.005"));
            checkBuyer(fixture, setup.bid, "399", "150.50");
            checkLedger(fixture, 2);
        }
    }
}

TEST_CASE(
    "Inconsistent order recovery pauses its market and leaves other markets available",
    "[postgres]"
) {
    using namespace std::chrono_literals;
    Fixture fixture;
    const auto setup = setupSettlement(fixture, false);
    fixture.run([&](Transaction& tx) {
        constexpr auto invalidate =
            "UPDATE reservations SET remaining_amount = 1 WHERE order_id = $1";
        tx.exec(invalidate, pqxx::params{setup.bid});
        return true;
    });

    database::Database db(fixture.scopedConfig(), 2);
    db.connect();
    oms::MarketQueue queue(2, 5s);
    oms::recoverMarkets(db, queue);

    const auto submit = [&](MarketId market) {
        auto result = std::make_shared<std::promise<database::Status>>();
        auto future = result->get_future();
        queue.submit(
            market,
            [](database::Completion finish) { finish(database::Status::OK); },
            [result](auto status) { result->set_value(status); }
        );
        REQUIRE(future.wait_for(5s) == std::future_status::ready);
        return future.get();
    };
    CHECK(submit(activeMarket) == database::Status::Unavailable);
    CHECK(submit(inactiveMarket) == database::Status::OK);
    queue.waitIdle();
    checkLedger(fixture, 0);
}

TEST_CASE("Two markets and a withdrawal cannot spend one shared account twice", "[postgres]") {
    using namespace std::chrono_literals;
    Fixture fixture;
    const MarketId secondMarket{-3};
    fixture.run([](Transaction& tx) {
        constexpr auto assets =
            "INSERT INTO assets VALUES (-3, 'ETH', 'Ether', 8), (4, 'TEST', 'Test quote', 6)";
        constexpr auto changeQuote = "UPDATE markets SET quote_asset_id = 4 WHERE id = -1";
        constexpr auto changeAccount = "UPDATE accounts SET asset_id = 4 WHERE id = -1";
        constexpr auto market =
            "INSERT INTO markets VALUES (-3, -3, 4, 0.01, 0.001, 0.005, 'ACTIVE')";
        tx.exec(assets);
        tx.exec(changeQuote);
        tx.exec(changeAccount);
        tx.exec(market);
        return true;
    });

    database::Database db(fixture.scopedConfig(), 2);
    db.connect();
    oms::MarketQueue queue(4, 5s);
    using Admission = std::expected<oms::AcceptedOrder, oms::AdmissionError>;
    using Outcome = std::expected<Admission, database::Status>;

    const auto admit = [&](MarketId id) {
        auto completion = std::make_shared<std::promise<Outcome>>();
        auto future = completion->get_future();
        queue.query(
            db,
            id,
            [id](Transaction& tx) {
                auto command = marketBuy();
                command.marketId = id;
                return AdmissionService::accept(tx, command);
            },
            [completion](Outcome result) { completion->set_value(std::move(result)); }
        );
        return future;
    };

    auto first = admit(activeMarket);
    auto second = admit(secondMarket);
    auto withdrawal = fixture.start([](Transaction& tx) {
        return transfers::TransferService::execute(
            tx,
            buyer,
            {AssetId{4}, TransferDirection::Withdraw, budget("0.1"), "shared-test"}
        );
    });
    REQUIRE(first.wait_for(5s) == std::future_status::ready);
    REQUIRE(second.wait_for(5s) == std::future_status::ready);
    REQUIRE(withdrawal.wait_for(5s) == std::future_status::ready);
    const auto a = first.get();
    const auto b = second.get();
    const auto transfer = withdrawal.get();
    REQUIRE(a);
    REQUIRE(b);
    REQUIRE(transfer);
    const bool withdrawn = transfer->status == TransferStatus::Completed;
    CHECK(
        static_cast<int>(a->has_value()) + static_cast<int>(b->has_value()) +
            static_cast<int>(withdrawn) ==
        1
    );

    CHECK(fixture.run([](Transaction& tx) {
        constexpr auto available = R"sql(
            SELECT balance - COALESCE((
                SELECT SUM(remaining_amount) FROM reservations
                WHERE account_id = -1 AND status = 'ACTIVE'
            ), 0) = 0.05 FROM accounts WHERE id = -1
        )sql";
        return tx.exec(available).one_row()[0].as<bool>();
    }));
    queue.waitIdle();
}

TEST_CASE("Order finalization logs the database status and original correlation ID", "[postgres]") {
    Fixture fixture;
    fixture.run([](Transaction& tx) {
        // Приём проходит, но БД не даёт выставить остаток в стакан.
        constexpr auto failRest =
            "ALTER TABLE orders ADD CONSTRAINT test_pending CHECK (matching_pending)";
        tx.exec(failRest);
        return true;
    });

    std::ostringstream messages;
    struct LogCapture {
            std::shared_ptr<spdlog::logger> previous = spdlog::default_logger();

            explicit LogCapture(std::ostream& output) {
                auto sink = std::make_shared<spdlog::sinks::ostream_sink_mt>(output);
                spdlog::set_default_logger(
                    std::make_shared<spdlog::logger>("placement-test", sink)
                );
            }

            ~LogCapture() {
                spdlog::set_default_logger(previous);
            }
    };
    LogCapture capture(messages);
    database::Database db(fixture.scopedConfig(), 1);
    db.connect();
    oms::MarketQueue queue(2, std::chrono::seconds(5));
    auto done = std::make_shared<std::promise<oms::PlacementResult>>();
    auto result = done->get_future();
    {
        metrics::Trace trace("test-finalization");
        oms::placeOrder(db, queue, limit(), [done](auto response) {
            done->set_value(std::move(response));
        });
    }
    REQUIRE(result.wait_for(std::chrono::seconds(10)) == std::future_status::ready);
    const auto response = result.get();
    REQUIRE_FALSE(response);
    CHECK(response.error() == database::Status::CommitUnknown);
    queue.waitIdle();
    db.disconnect();
    CHECK(
        messages.str().find(
            "failed during finalization status=constraint correlation_id=test-finalization"
        ) != std::string::npos
    );
}
