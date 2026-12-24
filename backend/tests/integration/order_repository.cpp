#include "db/order_repository.hpp"
#include "app/config.hpp"
#include "db/database.hpp"
#include "db/domain_sql.hpp"
#include "db/reservation_repository.hpp"
#include "matching/order_book.hpp"
#include "oms/admission.hpp"
#include "oms/settlement.hpp"
#include "test_database.hpp"

#include <chrono>
#include <exception>
#include <expected>
#include <fstream>
#include <future>
#include <iterator>
#include <memory>
#include <optional>
#include <stdexcept>
#include <string>
#include <string_view>
#include <thread>
#include <type_traits>
#include <utility>

#include <catch2/catch_test_macros.hpp>

using namespace exchange;
using namespace exchange::types;
using namespace std::chrono_literals;

namespace {
    constexpr UserId buyer{-1};
    constexpr UserId seller{-2};
    constexpr MarketId activeMarket{-1};
    constexpr MarketId inactiveMarket{-2};

    Quantity quantity(std::string_view text) {
        return Quantity{Decimal::fromString(text)};
    }

    Price price(std::string_view text) {
        return Price{Decimal::fromString(text)};
    }

    Amount budget(std::string_view text) {
        return Amount{Decimal::fromString(text)};
    }

    app::DatabaseConfig testConfig() {
        auto config = test::databaseConfig();
        config.pool_size = 2;
        config.timeout = 10s;
        return config;
    }

    oms::PlaceOrder limit(UserId owner = seller) {
        return {
            owner,
            activeMarket,
            OrderSide::Sell,
            OrderType::Limit,
            quantity("0.01"),
            price("10"),
            std::nullopt
        };
    }

    oms::PlaceOrder marketBuy() {
        return {
            buyer,
            activeMarket,
            OrderSide::Buy,
            OrderType::Market,
            quantity("0.01"),
            std::nullopt,
            budget("0.1")
        };
    }

    oms::Order acceptOrder(database::Transaction& tx, const oms::PlaceOrder& command) {
        return oms::AdmissionService::accept(tx, command).value().order;
    }

    class Fixture {
        private:
            pqxx::connection _admin;
            std::string _schema;
            database::Database _db;

        public:
            const database::OrderRepository orders{};

            explicit Fixture(const app::DatabaseConfig& config = testConfig())
                : _admin(config.connection_string), _db(config, 2) {
                // Два соединения работают с одним изолированным набором реальных таблиц.
                _db.connect();
                pqxx::work tx(_admin);
                _schema = "order_repository_test_" +
                          tx.exec("SELECT pg_backend_pid()").one_row()[0].as<std::string>();
                tx.exec("CREATE SCHEMA " + _schema);
                tx.exec("SET LOCAL search_path TO " + _schema);
                for (const auto* file :
                     {"0002_identity.sql",
                      "0003_trading.sql",
                      "0005_finance.sql",
                      "0006_orders_market_history.sql"}) {
                    std::ifstream stream(std::string(MIGRATIONS_DIR) + "/" + file);
                    REQUIRE(stream.is_open());
                    tx.exec(std::string(std::istreambuf_iterator<char>{stream}, {}));
                }
                tx.exec(R"sql(
                    INSERT INTO users (id, email, name, pwd_hash)
                    VALUES (-1, 'buyer@example.org', 'Buyer', 'hash'),
                        (-2, 'seller@example.org', 'Seller', 'hash');
                    INSERT INTO assets (id, symbol, name, decimals)
                    VALUES (-1, 'BTC', 'Bitcoin', 8), (-2, 'USDT', 'Tether', 6);
                    INSERT INTO accounts (id, user_id, asset_id, account_type, balance)
                    VALUES (-1, -1, -2, 'USER', 0.15), (-2, -2, -1, 'USER', 0.01);
                    INSERT INTO markets (
                        id, base_asset_id, quote_asset_id, tick_size, quantity_step, min_quantity, status
                    )
                    VALUES (-1, -1, -2, 0.01, 0.001, 0.005, 'ACTIVE'),
                        (-2, -2, -1, 0.01, 0.001, 0.005, 'INACTIVE');
                )sql")
                    .no_rows();
                tx.commit();
            }

            bool waitsFor(int blocker) {
                pqxx::nontransaction monitor(_admin);
                const auto deadline = std::chrono::steady_clock::now() + 3s;
                do {
                    if (monitor
                            .exec(
                                "SELECT EXISTS (SELECT FROM pg_stat_activity "
                                "WHERE $1 = ANY(pg_blocking_pids(pid)))",
                                pqxx::params{blocker}
                            )
                            .one_row()[0]
                            .as<bool>()) {
                        return true;
                    }
                    std::this_thread::sleep_for(10ms);
                }
                while (std::chrono::steady_clock::now() < deadline);
                return false;
            }

            ~Fixture() {
                _db.disconnect();
                try {
                    pqxx::work tx(_admin);
                    tx.exec("DROP SCHEMA " + _schema + " CASCADE");
                    tx.commit();
                }
                catch (const std::exception& error) {
                    WARN("Failed to remove test schema: " << error.what());
                }
            }

            // Проверяем результат, который получает вызывающий код после завершения транзакции.
            template <typename Query> auto runResult(Query query) {
                using Value = std::invoke_result_t<Query&, database::Transaction&>;
                using Result = std::expected<Value, database::Status>;
                auto promise = std::make_shared<std::promise<Result>>();
                auto future = promise->get_future();
                _db.query(
                    [schema = _schema,
                     query = std::move(query)](database::Transaction& tx) mutable {
                        tx.exec("SET LOCAL search_path TO " + schema);
                        return query(tx);
                    },
                    [promise](Result result) { promise->set_value(std::move(result)); }
                );
                REQUIRE(future.wait_for(5s) == std::future_status::ready);
                return future.get();
            }

            template <typename Query> auto start(Query query) {
                using Value = std::invoke_result_t<Query&, database::Transaction&>;
                auto promise = std::make_shared<std::promise<Value>>();
                auto error = std::make_shared<std::exception_ptr>();
                auto future = promise->get_future();
                _db.query(
                    [schema = _schema,
                     query = std::move(query),
                     error](database::Transaction& tx) mutable {
                        try {
                            tx.exec("SET LOCAL search_path TO " + schema);
                            return query(tx);
                        }
                        catch (...) {
                            *error = std::current_exception();
                            throw;
                        }
                    },
                    [promise, error](std::expected<Value, database::Status> result) {
                        if (result) {
                            promise->set_value(std::move(*result));
                        }
                        else if (*error) {
                            promise->set_exception(*error);
                        }
                        else {
                            promise->set_exception(
                                std::make_exception_ptr(std::runtime_error("Database job failed"))
                            );
                        }
                    }
                );
                return future;
            }

            template <typename Query> auto run(Query query) {
                auto result = start(std::move(query));
                REQUIRE(result.wait_for(5s) == std::future_status::ready);
                return result.get();
            }
    };
}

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
        tx.exec("UPDATE accounts SET balance = 0.02 WHERE id = -2");
        const auto first = acceptOrder(tx, limit());
        (void)fixture.orders.rest(tx, activeMarket, first.id);
        tx.exec(
            "UPDATE orders SET created_at = '2099-01-01 00:00:00+00' WHERE id = $1",
            pqxx::params{first.id}
        );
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
            tx.exec(R"sql(
                INSERT INTO assets VALUES (-3, 'ETH', 'Ether', 8);
            )sql");
            tx.exec(R"sql(
                INSERT INTO markets VALUES (-3, -3, -2, 0.01, 0.001, 0.005, 'ACTIVE');
            )sql");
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
            auto accepted = AdmissionService::accept(tx, marketBuy());
            tx.exec("SELECT 1 / 0");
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
        auto accepted = AdmissionService::accept(tx, marketBuy());
        held->set_value(tx.exec("SELECT pg_backend_pid()").one_row()[0].as<int>());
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

namespace {
    using oms::SettlementService;

    struct SettlementOrders {
            OrderId ask;
            std::optional<OrderId> secondAsk;
            OrderId bid;
    };

    SettlementOrders setupSettlement(Fixture& fixture, bool partial, bool market = false) {
        return fixture.run([&, partial, market](Transaction& tx) {
            tx.exec(R"sql(
                UPDATE accounts SET balance = CASE WHEN id = -1 THEN 1000 ELSE 0.02 END
                WHERE id IN (-1, -2)
            )sql");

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
                bid.maxQuoteAmount = budget("315");
            }
            return SettlementOrders{
                first,
                second,
                AdmissionService::accept(tx, bid).value().order.id
            };
        });
    }

    matching::Fill fillAt(OrderId ask, OrderId bid, const char* rate, const char* volume) {
        const auto executionPrice = price(rate);
        const auto executionQuantity = quantity(volume);
        return {
            ask,
            bid,
            executionPrice,
            executionQuantity,
            notional(executionPrice, executionQuantity)
        };
    }

    void checkBuyer(Fixture& fixture, OrderId bid, const char* balance, const char* reserved) {
        CHECK(fixture.run([&](Transaction& tx) {
            return tx
                .exec(
                    R"sql(
                    SELECT a.balance = $2 AND r.remaining_amount = $3
                    FROM reservations r JOIN accounts a ON a.id = r.account_id
                    WHERE r.order_id = $1
                )sql",
                    pqxx::params{bid, budget(balance), budget(reserved)}
                )
                .one_row()[0]
                .as<bool>();
        }));
    }

    void checkLedger(Fixture& fixture, int tradeCount) {
        CHECK(fixture.run([tradeCount](Transaction& tx) {
            return tx
                .exec(
                    R"sql(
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
            )sql",
                    pqxx::params{tradeCount}
                )
                .one_row()[0]
                .as<bool>();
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
    SECTION("Failure after writing the entire settlement") {
        CHECK_THROWS_AS(
            fixture.run([&](Transaction& tx) -> bool {
                (void)SettlementService::settle(tx, activeMarket, fill);
                throw std::runtime_error("Simulated failure before COMMIT");
            }),
            std::runtime_error
        );
    }
    checkBuyer(fixture, setup.bid, "1000", "602");
    checkLedger(fixture, 0);
    CHECK(fixture.run([](Transaction& tx) {
        return tx
            .exec(
                "SELECT count(*) = 2 AND bool_and(status = 'OPEN' AND filled_quantity = 0) FROM orders"
            )
            .one_row()[0]
            .as<bool>();
    }));
    CHECK(fixture.run([](Transaction& tx) {
        return tx
            .exec(
                "SELECT count(*) = 2 AND bool_and(status = 'ACTIVE' AND remaining_amount = amount) "
                "FROM reservations"
            )
            .one_row()[0]
            .as<bool>();
    }));
}
