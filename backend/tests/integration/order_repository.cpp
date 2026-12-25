#include "db/order_repository.hpp"
#include "order_fixture.hpp"

#include <catch2/catch_test_macros.hpp>

using namespace exchange;
using namespace exchange::types;
using namespace exchange::test::orders;
using namespace std::chrono_literals;

TEST_CASE("Order admission rejects invalid commands without storing an order", "[postgres]") {
    Fixture fixture;
    using database::Transaction;

    auto command = limit();
    const auto create = [&] {
        return fixture.run([&](Transaction& tx) { return acceptOrder(tx, command); });
    };

    command.side = static_cast<OrderSide>(42);
    CHECK_THROWS_AS(create(), std::invalid_argument);
    command = limit();
    command.type = static_cast<OrderType>(42);
    CHECK_THROWS_AS(create(), std::invalid_argument);
    for (const auto* invalid : {"0", "-1", "0.004", "0.0051"}) {
        command = limit();
        command.quantity = quantity(invalid);
        CHECK_THROWS_AS(create(), std::invalid_argument);
    }
    for (const auto* invalid : {"0", "-1", "10.001"}) {
        command = limit();
        command.price = price(invalid);
        CHECK_THROWS_AS(create(), std::invalid_argument);
    }
    command = limit();
    command.price.reset();
    CHECK_THROWS_AS(create(), std::invalid_argument);
    command = limit();
    command.maxQuoteAmount = budget("1");
    CHECK_THROWS_AS(create(), std::invalid_argument);

    command = marketBuy();
    command.price = price("10");
    CHECK_THROWS_AS(create(), std::invalid_argument);
    command = marketBuy();
    command.maxQuoteAmount.reset();
    CHECK_THROWS_AS(create(), std::invalid_argument);
    for (const auto* invalid : {"0", "-1", "0.0000001"}) {
        command = marketBuy();
        command.maxQuoteAmount = budget(invalid);
        CHECK_THROWS_AS(create(), std::invalid_argument);
    }
    command = marketBuy();
    command.side = OrderSide::Sell;
    CHECK_THROWS_AS(create(), std::invalid_argument);

    command = limit();
    command.marketId = inactiveMarket;
    CHECK_THROWS_AS(create(), std::domain_error);
    command.marketId = MarketId{-999};
    CHECK_THROWS_AS(create(), std::out_of_range);

    CHECK(
        fixture.run([&](Transaction& tx) { return fixture.orders.history(tx, buyer, 10); }).empty()
    );
    CHECK(
        fixture.run([&](Transaction& tx) { return fixture.orders.history(tx, seller, 10); }).empty()
    );
}

TEST_CASE("Repository moves an order through matching, resting and terminal states", "[postgres]") {
    Fixture fixture;
    using database::Transaction;
    const auto maker = fixture.run([&](Transaction& tx) { return acceptOrder(tx, limit()); });
    CHECK(maker.progress.status == OrderStatus::Open);
    CHECK(maker.progress.matchingPending);
    CHECK(maker.remaining() == maker.quantity);
    const auto pending =
        fixture.run([&](Transaction& tx) { return fixture.orders.findPending(tx, activeMarket); });
    REQUIRE(pending);
    CHECK(pending->id == maker.id);
    CHECK(fixture.run(
                     [&](Transaction& tx) { return fixture.orders.listResting(tx, activeMarket); }
    ).empty());
    CHECK_THROWS_AS(
        fixture.run([&](Transaction& tx) { return acceptOrder(tx, marketBuy()); }),
        pqxx::unique_violation
    );

    const auto fill = [&](OrderId id, std::string_view amount) {
        return fixture.run([&](Transaction& tx) {
            return fixture.orders.applyFill(tx, activeMarket, id, quantity(amount));
        });
    };
    CHECK_THROWS_AS(fill(maker.id, "0"), std::invalid_argument);
    CHECK_THROWS_AS(fill(maker.id, "0.0001"), std::invalid_argument);
    CHECK_THROWS_AS(fill(maker.id, "0.011"), std::invalid_argument);
    const auto partial = fill(maker.id, "0.001");
    CHECK(partial.progress.status == OrderStatus::PartiallyFilled);
    CHECK(partial.progress.matchingPending);
    CHECK(partial.remaining() == quantity("0.009"));
    REQUIRE(partial.updatedAt);
    CHECK(*partial.updatedAt >= partial.createdAt);

    const auto resting = fixture.run([&](Transaction& tx) {
        return fixture.orders.rest(tx, activeMarket, maker.id);
    });
    CHECK(resting.progress.status == OrderStatus::PartiallyFilled);
    CHECK_FALSE(resting.progress.matchingPending);
    const auto book =
        fixture.run([&](Transaction& tx) { return fixture.orders.listResting(tx, activeMarket); });
    REQUIRE(book.size() == 1);
    CHECK(book.front().remaining() == quantity("0.009"));
    CHECK_FALSE(fixture.run([&](Transaction& tx) {
        return fixture.orders.findPending(tx, activeMarket);
    }));

    const auto taker = fixture.run([&](Transaction& tx) { return acceptOrder(tx, marketBuy()); });
    CHECK_FALSE(taker.price);
    CHECK_THROWS_AS(
        fixture.run([&](Transaction& tx) {
            return fixture.orders.rest(tx, activeMarket, taker.id);
        }),
        std::domain_error
    );
    const auto locked = fixture.run([&](Transaction& tx) {
        return fixture.orders.lockForMatching(tx, activeMarket, taker.id, maker.id);
    });
    CHECK(locked[0].id == maker.id);
    CHECK(locked[1].id == taker.id);
    CHECK_FALSE(fill(maker.id, "0.003").progress.matchingPending);
    const auto filled = fill(maker.id, "0.006");
    CHECK(filled.progress.status == OrderStatus::Filled);
    CHECK(filled.progress.filledQuantity == filled.quantity);
    CHECK_FALSE(filled.progress.matchingPending);
    CHECK_FALSE(fixture.run([&](Transaction& tx) {
        return fixture.orders.findOpen(tx, maker.id);
    }));

    const auto canceled = fixture.run([&](Transaction& tx) {
        (void)fixture.orders.applyFill(tx, activeMarket, taker.id, quantity("0.009"));
        return fixture.orders.cancelByOms(tx, activeMarket, taker.id);
    });
    CHECK(canceled.progress.status == OrderStatus::Canceled);
    CHECK(canceled.progress.filledQuantity == quantity("0.009"));
    CHECK_FALSE(canceled.progress.matchingPending);

    auto rejectedCommand = limit();
    rejectedCommand.quantity = quantity("0.004");
    const auto rejected = fixture.run([&](Transaction& tx) {
        return fixture.orders.recordRejected(tx, rejectedCommand);
    });
    CHECK(rejected.progress.status == OrderStatus::Rejected);
    CHECK_FALSE(rejected.progress.matchingPending);

    for (const auto& terminal : {filled, canceled, rejected}) {
        CHECK_THROWS_AS(fill(terminal.id, "0.001"), std::domain_error);
        CHECK_THROWS_AS(
            fixture.run([&](Transaction& tx) {
                return fixture.orders.cancelByOms(tx, activeMarket, terminal.id);
            }),
            std::domain_error
        );
        const auto fetched =
            fixture.run([&](Transaction& tx) { return fixture.orders.find(tx, terminal.id); });
        REQUIRE(fetched);
        CHECK(fetched->progress.status == terminal.progress.status);
        CHECK(fetched->progress.filledQuantity == terminal.progress.filledQuantity);
        CHECK(fetched->updatedAt == terminal.updatedAt);
    }
}

TEST_CASE(
    "Cancellation returns distinct owner and state errors through Database::query",
    "[postgres]"
) {
    Fixture fixture;
    using database::Transaction;
    const auto order = fixture.run([&](Transaction& tx) { return acceptOrder(tx, limit()); });

    const auto cancel = [&](UserId owner) {
        auto result = fixture.runResult([&, owner](Transaction& tx) {
            return fixture.orders.cancel(tx, activeMarket, order.id, owner);
        });
        REQUIRE(result.has_value());
        return std::move(*result);
    };

    const auto foreign = cancel(buyer);
    REQUIRE_FALSE(foreign);
    CHECK(foreign.error() == oms::CancelError::NotOwner);

    const auto pending = cancel(seller);
    REQUIRE_FALSE(pending);
    CHECK(pending.error() == oms::CancelError::InvalidOrderState);

    (void)fixture.run([&](Transaction& tx) {
        return fixture.orders.rest(tx, activeMarket, order.id);
    });

    const auto accepted = cancel(seller);
    REQUIRE(accepted);
    CHECK(accepted->progress.status == OrderStatus::Canceled);

    const auto repeated = cancel(seller);
    REQUIRE_FALSE(repeated);
    CHECK(repeated.error() == oms::CancelError::InvalidOrderState);
    const auto stored =
        fixture.run([&](Transaction& tx) { return fixture.orders.find(tx, order.id); });
    REQUIRE(stored);
    CHECK(stored->progress.status == OrderStatus::Canceled);
    CHECK(stored->updatedAt == accepted->updatedAt);
}

TEST_CASE("A complete MARKET SELL fill closes an OPEN order", "[postgres]") {
    Fixture fixture;
    using database::Transaction;

    auto buy = limit(buyer);
    buy.side = OrderSide::Buy;
    const auto maker = fixture.run([&](Transaction& tx) {
        const auto accepted = acceptOrder(tx, buy);
        return fixture.orders.rest(tx, activeMarket, accepted.id);
    });
    CHECK(maker.progress.status == OrderStatus::Open);
    CHECK_FALSE(maker.progress.matchingPending);

    auto sell = marketBuy();
    sell.userId = seller;
    sell.side = OrderSide::Sell;
    sell.maxQuoteAmount.reset();
    const auto taker = fixture.run([&](Transaction& tx) { return acceptOrder(tx, sell); });
    CHECK(taker.progress.status == OrderStatus::Open);
    CHECK_THROWS_AS(
        fixture.run([&](Transaction& tx) -> bool {
            (void)fixture.orders.applyMatch(tx, activeMarket, maker.id, taker.id, maker.quantity);
            throw std::runtime_error("Settlement failed");
        }),
        std::runtime_error
    );
    for (const auto& order : {maker, taker}) {
        const auto stored =
            fixture.run([&](Transaction& tx) { return fixture.orders.find(tx, order.id).value(); });
        CHECK(stored.remaining() == order.quantity);
        CHECK(stored.progress.status == OrderStatus::Open);
    }
    const auto pair = fixture.run([&](Transaction& tx) {
        return fixture.orders.applyMatch(tx, activeMarket, taker.id, maker.id, taker.quantity);
    });
    CHECK(pair[0].id == maker.id);
    CHECK(pair[0].progress.status == OrderStatus::Filled);
    const auto& filled = pair[1];
    CHECK(filled.id == taker.id);
    CHECK(filled.progress.status == OrderStatus::Filled);
    CHECK(filled.remaining() == quantity("0"));
    CHECK_FALSE(filled.progress.matchingPending);
    CHECK(fixture.run(
                     [&](Transaction& tx) { return fixture.orders.listResting(tx, activeMarket); }
    ).empty());
}

TEST_CASE("History cursor preserves equal timestamps and separates owners", "[postgres]") {
    Fixture fixture;
    using database::Transaction;
    const auto older = fixture.run([&](Transaction& tx) {
        constexpr auto setBalance = "UPDATE accounts SET balance = 0.02 WHERE id = -2";
        tx.exec(setBalance);
        const auto first = acceptOrder(tx, limit());
        (void)fixture.orders.rest(tx, activeMarket, first.id);
        constexpr auto setCreatedAt =
            "UPDATE orders SET created_at = '2099-01-01 00:00:00+00' WHERE id = $1";
        tx.exec(setCreatedAt, pqxx::params{first.id});
        return fixture.orders.find(tx, first.id).value();
    });
    const auto newer = fixture.run([&](Transaction& tx) {
        auto second = acceptOrder(tx, limit());
        (void)fixture.orders.cancelByOms(tx, activeMarket, second.id);
        (void)acceptOrder(tx, marketBuy());
        return second;
    });
    CHECK(newer.createdAt == older.createdAt);
    const auto firstPage =
        fixture.run([&](Transaction& tx) { return fixture.orders.history(tx, seller, 1); });
    REQUIRE(firstPage.size() == 1);
    CHECK(firstPage.front().id == newer.id);
    const auto secondPage = fixture.run([&](Transaction& tx) {
        return fixture.orders
            .history(tx, seller, 10, database::OrderHistoryCursor{newer.createdAt, newer.id});
    });
    REQUIRE(secondPage.size() == 1);
    CHECK(secondPage.front().id == older.id);
    CHECK_THROWS_AS(
        fixture.run([&](Transaction& tx) { return fixture.orders.history(tx, seller, 0); }),
        std::invalid_argument
    );
}

TEST_CASE(
    "Open-only history filters active orders before the limit and paginates cleanly",
    "[postgres]"
) {
    Fixture fixture;
    using database::Transaction;

    struct Seeded {
            OrderId open;
            OrderId partial;
    };
    const auto seeded = fixture.run([&](Transaction& tx) {
        constexpr auto insertOpen = R"sql(
                INSERT INTO orders (
                    user_id, market_id, side, order_type, status, quantity,
                    filled_quantity, price, matching_pending, created_at
                )
                VALUES (
                    -2, -1, 'SELL', 'LIMIT', 'OPEN', 0.01, 0, 10, false,
                    '2000-01-01 00:00:00+00'
                )
                RETURNING id
            )sql";
        constexpr auto insertPartial = R"sql(
                INSERT INTO orders (
                    user_id, market_id, side, order_type, status, quantity,
                    filled_quantity, price, matching_pending, created_at
                )
                VALUES (
                    -2, -1, 'SELL', 'LIMIT', 'PARTIALLY_FILLED', 0.01, 0.004, 9, false,
                    '2000-01-02 00:00:00+00'
                )
                RETURNING id
            )sql";
        constexpr auto insertClosed = R"sql(
                INSERT INTO orders (
                    user_id, market_id, side, order_type, status, quantity,
                    filled_quantity, price, matching_pending, created_at
                )
                SELECT
                    -2, -1, 'SELL', 'LIMIT',
                    CASE g % 3
                        WHEN 0 THEN 'FILLED'
                        WHEN 1 THEN 'CANCELED'
                        ELSE 'REJECTED'
                    END,
                    0.01,
                    CASE WHEN g % 3 = 0 THEN 0.01 ELSE 0 END,
                    10, false,
                    TIMESTAMPTZ '2099-01-01 00:00:00+00' + g * INTERVAL '1 second'
                FROM generate_series(1, 51) AS g
            )sql";
        const auto open = tx.exec(insertOpen).one_row()[0].as<OrderId>();
        const auto partial = tx.exec(insertPartial).one_row()[0].as<OrderId>();
        tx.exec(insertClosed);
        return Seeded{open, partial};
    });

    const auto legacy =
        fixture.run([&](Transaction& tx) { return fixture.orders.history(tx, seller, 50); });
    REQUIRE(legacy.size() == 50);
    bool legacyHasActive = false;
    for (const auto& order : legacy) {
        legacyHasActive = legacyHasActive || order.isActive();
    }
    CHECK_FALSE(legacyHasActive);

    const auto active = fixture.run([&](Transaction& tx) {
        return fixture.orders.history(tx, seller, 50, std::nullopt, true);
    });
    REQUIRE(active.size() == 2);
    CHECK(active[0].id == seeded.partial);
    CHECK(active[0].progress.status == OrderStatus::PartiallyFilled);
    CHECK(active[1].id == seeded.open);
    CHECK(active[1].progress.status == OrderStatus::Open);

    const auto limited = fixture.run([&](Transaction& tx) {
        return fixture.orders.history(tx, seller, 1, std::nullopt, true);
    });
    REQUIRE(limited.size() == 1);
    CHECK(limited.front().id == seeded.partial);

    fixture.run([&](Transaction& tx) {
        constexpr auto insertMixed = R"sql(
                INSERT INTO orders (
                    user_id, market_id, side, order_type, status, quantity,
                    filled_quantity, price, matching_pending, created_at
                )
                SELECT
                    -2, -1, 'SELL', 'LIMIT',
                    CASE
                        WHEN g % 4 = 0 THEN
                            CASE g % 3
                                WHEN 0 THEN 'FILLED'
                                WHEN 1 THEN 'CANCELED'
                                ELSE 'REJECTED'
                            END
                        WHEN g % 5 = 0 THEN 'PARTIALLY_FILLED'
                        ELSE 'OPEN'
                    END,
                    0.01,
                    CASE
                        WHEN g % 4 = 0 AND g % 3 = 0 THEN 0.01
                        WHEN g % 4 <> 0 AND g % 5 = 0 THEN 0.004
                        ELSE 0
                    END,
                    10, false,
                    TIMESTAMPTZ '2030-01-01 00:00:00+00' + g * INTERVAL '1 minute'
                FROM generate_series(1, 75) AS g
            )sql";
        tx.exec(insertMixed);
        return 0;
    });

    const auto expected = fixture.run([&](Transaction& tx) {
        constexpr auto selectActive = R"sql(
                SELECT id
                FROM orders
                WHERE user_id = $1 AND status IN ('OPEN', 'PARTIALLY_FILLED')
                ORDER BY created_at DESC, id DESC
            )sql";
        const auto rows = tx.exec(selectActive, pqxx::params{seller});
        std::vector<OrderId> ids;
        ids.reserve(rows.size());
        for (const auto row : rows) {
            ids.push_back(row[0].as<OrderId>());
        }
        return ids;
    });
    REQUIRE(expected.size() > 50);

    std::vector<OrderId> collected;
    std::optional<database::OrderHistoryCursor> cursor;
    for (int guard = 0; guard < 10; ++guard) {
        const auto page = fixture.run([&](Transaction& tx) {
            return fixture.orders.history(tx, seller, 50, cursor, true);
        });
        for (const auto& order : page) {
            CHECK(order.userId == seller);
            CHECK(order.isActive());
            collected.push_back(order.id);
        }
        REQUIRE(collected.size() <= expected.size());
        if (page.size() < 50) {
            break;
        }
        cursor = database::OrderHistoryCursor{page.back().createdAt, page.back().id};
    }
    REQUIRE(collected.size() == expected.size());
    CHECK(collected == expected);
}

TEST_CASE("Concurrent fills validate the remainder after taking the market lock", "[postgres]") {
    Fixture fixture;
    using database::Transaction;
    const auto id = fixture.run([&](Transaction& tx) { return acceptOrder(tx, limit()).id; });
    auto held = std::make_shared<std::promise<void>>();
    auto heldFuture = held->get_future();
    std::promise<void> release;
    const auto gate = release.get_future().share();
    auto first = fixture.start([&, held, gate](Transaction& tx) {
        const auto filled = fixture.orders.applyFill(tx, activeMarket, id, quantity("0.006"));
        held->set_value();
        if (gate.wait_for(5s) != std::future_status::ready) {
            throw std::runtime_error("Timed out waiting for the test to release the transaction");
        }
        return filled;
    });
    REQUIRE(heldFuture.wait_for(4s) == std::future_status::ready);
    auto second = fixture.start([&](Transaction& tx) {
        return fixture.orders.applyFill(tx, activeMarket, id, quantity("0.005"));
    });
    const auto waiting = second.wait_for(50ms);
    release.set_value();
    CHECK(waiting == std::future_status::timeout);
    REQUIRE(first.wait_for(5s) == std::future_status::ready);
    CHECK(first.get().progress.filledQuantity == quantity("0.006"));
    REQUIRE(second.wait_for(5s) == std::future_status::ready);
    CHECK_THROWS_AS(second.get(), std::invalid_argument);
    const auto open = fixture.run([&](Transaction& tx) { return fixture.orders.findOpen(tx, id); });
    REQUIRE(open);
    CHECK(open->remaining() == quantity("0.004"));
}

namespace {
    using database::ReservationRepository;
    using database::Transaction;
    using oms::AdmissionService;

    void addSecondMarket(Fixture& fixture) {
        fixture.run([](Transaction& tx) {
            constexpr auto insertAsset = R"sql(
                INSERT INTO assets VALUES (-3, 'ETH', 'Ether', 8);
            )sql";
            constexpr auto insertMarket = R"sql(
                INSERT INTO markets VALUES (-3, -3, -2, 0.01, 0.001, 0.005, 'ACTIVE');
            )sql";
            tx.exec(insertAsset);
            tx.exec(insertMarket);
            return true;
        });
    }

    void checkMoney(Fixture& fixture, int count) {
        CHECK(fixture.run([count](Transaction& tx) {
            static constexpr auto query = R"sql(
                SELECT (SELECT count(*) FROM orders) = $1
                    AND (SELECT count(*) FROM reservations) = $1
                    AND (SELECT balance FROM accounts WHERE id = -1) = 0.15
                    AND (SELECT balance FROM accounts WHERE id = -2) = 0.01
                    AND NOT EXISTS (SELECT FROM ledger_entries)
                    AND NOT EXISTS (SELECT FROM ledger_transactions)
            )sql";
            const auto result = tx.exec(query, pqxx::params{count});
            return result.one_row()[0].as<bool>();
        }));
    }
}

TEST_CASE("Admission reserves the spending asset without posting money", "[postgres][reserve]") {
    Fixture fixture;
    auto command = limit();
    auto expected = budget("0.01");
    AccountId account{-2};
    SECTION("LIMIT SELL exactly covers the account") {}
    SECTION("MARKET SELL") {
        command.type = OrderType::Market;
        command.price.reset();
    }
    SECTION("LIMIT BUY reserves quantity times limit price") {
        command.side = OrderSide::Buy;
        command.userId = buyer;
        expected = budget("0.1");
        account = AccountId{-1};
    }
    SECTION("MARKET BUY reserves the entire budget") {
        command = marketBuy();
        command.maxQuoteAmount = budget("0.123456");
        expected = *command.maxQuoteAmount;
        account = AccountId{-1};
    }
    auto accepted =
        fixture.run([&](Transaction& tx) { return AdmissionService::accept(tx, command); });
    REQUIRE(accepted.has_value());
    const auto& reserve = accepted->reservation;
    CHECK(reserve.account == account);
    CHECK(reserve.order == accepted->order.id);
    CHECK(reserve.status == ReservationStatus::Active);
    CHECK(reserve.amount == expected);
    CHECK(reserve.remaining == expected);
    checkMoney(fixture, 1);
}

TEST_CASE("Admission failure leaves neither order nor reservation", "[postgres][reserve]") {
    Fixture fixture;
    SECTION("Missing spending account") {
        auto result =
            fixture.run([](Transaction& tx) { return AdmissionService::accept(tx, limit(buyer)); });
        REQUIRE_FALSE(result.has_value());
        CHECK(result.error() == oms::AdmissionError::InsufficientFunds);
    }
    SECTION("Rollback after both inserts") {
        auto result = fixture.runResult([](Transaction& tx) {
            constexpr auto fail = "SELECT 1 / 0";
            auto accepted = AdmissionService::accept(tx, marketBuy());
            tx.exec(fail);
            return accepted;
        });
        REQUIRE_FALSE(result.has_value());
    }
    checkMoney(fixture, 0);
}

TEST_CASE("Two markets contend for the same quote balance", "[postgres][reserve]") {
    Fixture fixture;
    addSecondMarket(fixture);
    std::promise<void> release;
    auto gate = release.get_future().share();
    auto held = std::make_shared<std::promise<int>>();
    auto ready = held->get_future();
    auto first = fixture.start([held, gate](Transaction& tx) {
        constexpr auto backendPid = "SELECT pg_backend_pid()";
        auto accepted = AdmissionService::accept(tx, marketBuy());
        held->set_value(tx.exec(backendPid).one_row()[0].as<int>());
        if (gate.wait_for(5s) != std::future_status::ready) {
            throw std::runtime_error("Admission test timed out");
        }
        return accepted;
    });
    REQUIRE(ready.wait_for(4s) == std::future_status::ready);
    auto second = fixture.start([](Transaction& tx) {
        auto command = marketBuy();
        command.marketId = MarketId{-3};
        return AdmissionService::accept(tx, command);
    });
    const auto waiting = fixture.waitsFor(ready.get());
    release.set_value();
    CHECK(waiting);
    REQUIRE(first.get().has_value());
    auto rejected = second.get();
    REQUIRE_FALSE(rejected.has_value());
    CHECK(rejected.error() == oms::AdmissionError::InsufficientFunds);
    checkMoney(fixture, 1);
}

TEST_CASE("Reservation transitions preserve original amount", "[postgres][reserve]") {
    Fixture fixture;
    auto result = fixture.run([](Transaction& tx) {
        auto accepted = AdmissionService::accept(tx, marketBuy()).value();
        auto locked = ReservationRepository::lock(tx, accepted.order.id);
        return ReservationRepository::consume(tx, locked, budget("0.04"), budget("0.06"));
    });
    CHECK(result.status == ReservationStatus::Active);
    CHECK(result.amount == budget("0.1"));
    CHECK(result.remaining == budget("0.06"));
    SECTION("Release unused remainder") {
        auto closed = fixture.run([&](Transaction& tx) {
            return ReservationRepository::release(
                tx,
                ReservationRepository::lock(tx, result.order)
            );
        });
        CHECK(closed.status == ReservationStatus::Released);
        CHECK(closed.remaining == budget("0"));
    }
    SECTION("Repeated release fails even with a stale active reservation") {
        fixture.run([&](Transaction& tx) {
            return ReservationRepository::release(
                tx,
                ReservationRepository::lock(tx, result.order)
            );
        });
        CHECK_THROWS_AS(
            fixture.run([&](Transaction& tx) {
                return ReservationRepository::release(tx, result);
            }),
            pqxx::unexpected_rows
        );
    }
    SECTION("Consume last step") {
        auto closed = fixture.run([&](Transaction& tx) {
            return ReservationRepository::consume(
                tx,
                ReservationRepository::lock(tx, result.order),
                budget("0.06"),
                budget("0")
            );
        });
        CHECK(closed.status == ReservationStatus::Consumed);
    }
    SECTION("Reject excessive spending") {
        CHECK_THROWS_AS(
            fixture.run([&](Transaction& tx) {
                return ReservationRepository::consume(
                    tx,
                    ReservationRepository::lock(tx, result.order),
                    budget("0.07"),
                    budget("0")
                );
            }),
            std::invalid_argument
        );
    }
    checkMoney(fixture, 1);
}

TEST_CASE("Consumption releases unused budget and rejects invalid amounts", "[postgres][reserve]") {
    Fixture fixture;
    const auto order = fixture.run([](Transaction& tx) { return acceptOrder(tx, marketBuy()); });
    const auto consume = [&](const Amount& spent, const Amount& left) {
        return fixture.run([&](Transaction& tx) {
            const auto locked = ReservationRepository::lock(tx, order.id);
            return ReservationRepository::consume(tx, locked, spent, left);
        });
    };

    SECTION("Partial fill frees the price difference") {
        const auto active = consume(budget("0.04"), budget("0.05"));
        CHECK(active.status == ReservationStatus::Active);
        CHECK(active.remaining == budget("0.05"));
        CHECK(active.amount == budget("0.1"));
    }
    SECTION("Final fill releases the unspent budget") {
        const auto closed = consume(budget("0.08"), budget("0"));
        CHECK(closed.status == ReservationStatus::Released);
        CHECK(closed.remaining == budget("0"));
    }
    SECTION("Invalid consumption preserves the full reservation") {
        CHECK_THROWS_AS(consume(budget("0.04"), budget("0.07")), std::invalid_argument);
        CHECK_THROWS_AS(consume(budget("0"), budget("0.1")), std::invalid_argument);
        CHECK_THROWS_AS(consume(budget("0.04"), budget("-0.01")), std::invalid_argument);
        const auto unchanged =
            fixture.run([&](Transaction& tx) { return ReservationRepository::lock(tx, order.id); });
        CHECK(unchanged.status == ReservationStatus::Active);
        CHECK(unchanged.remaining == budget("0.1"));
    }
    checkMoney(fixture, 1);
}
