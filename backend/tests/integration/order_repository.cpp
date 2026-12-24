#include "db/order_repository.hpp"
#include "app/config.hpp"
#include "db/database.hpp"
#include "db/domain_sql.hpp"
#include "test_database.hpp"

#include <chrono>
#include <exception>
#include <expected>
#include <fstream>
#include <future>
#include <iterator>
#include <memory>
#include <stdexcept>
#include <string>
#include <string_view>
#include <type_traits>
#include <unordered_map>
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
        tests::requireTestDatabase();
        auto config = app::Config::load().database;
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

    class Fixture {
        private:
            pqxx::connection _admin;
            std::string _schema;
            database::Database _db;

        public:
            const database::OrderRepository orders{};

            explicit Fixture(const app::DatabaseConfig& config = testConfig())
                : _admin(
                      std::unordered_map<std::string, std::string>{
                          {"host", config.host},
                          {"port", std::to_string(config.port)},
                          {"dbname", config.name},
                          {"user", config.user},
                          {"password", config.password}
                      }
                  ),
                  _db(config, 2) {
                // Два соединения работают с одним изолированным набором реальных таблиц.
                _db.connect();
                pqxx::work tx(_admin);
                _schema = "order_repository_test_" +
                          tx.exec("SELECT pg_backend_pid()").one_row()[0].as<std::string>();
                tx.exec("CREATE SCHEMA " + _schema);
                tx.exec("SET LOCAL search_path TO " + _schema);
                for (const auto* file :
                     {"0002_identity.sql", "0003_trading.sql", "0006_orders_market_history.sql"}) {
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
                    INSERT INTO markets (
                        id, base_asset_id, quote_asset_id, tick_size, quantity_step, min_quantity, status
                    )
                    VALUES (-1, -1, -2, 0.01, 0.001, 0.005, 'ACTIVE'),
                        (-2, -2, -1, 0.01, 0.001, 0.005, 'INACTIVE');
                )sql")
                    .no_rows();
                tx.commit();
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
        return fixture.run([&](Transaction& tx) { return fixture.orders.create(tx, command); });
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
    const auto maker =
        fixture.run([&](Transaction& tx) { return fixture.orders.create(tx, limit()); });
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
        fixture.run([&](Transaction& tx) { return fixture.orders.create(tx, marketBuy()); }),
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

    const auto taker =
        fixture.run([&](Transaction& tx) { return fixture.orders.create(tx, marketBuy()); });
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
    const auto order =
        fixture.run([&](Transaction& tx) { return fixture.orders.create(tx, limit()); });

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
        const auto accepted = fixture.orders.create(tx, buy);
        return fixture.orders.rest(tx, activeMarket, accepted.id);
    });
    CHECK(maker.progress.status == OrderStatus::Open);
    CHECK_FALSE(maker.progress.matchingPending);

    auto sell = marketBuy();
    sell.userId = seller;
    sell.side = OrderSide::Sell;
    sell.maxQuoteAmount.reset();
    const auto taker =
        fixture.run([&](Transaction& tx) { return fixture.orders.create(tx, sell); });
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
        const auto first = fixture.orders.create(tx, limit());
        (void)fixture.orders.rest(tx, activeMarket, first.id);
        tx.exec(
            "UPDATE orders SET created_at = '2099-01-01 00:00:00+00' WHERE id = $1",
            pqxx::params{first.id}
        );
        return fixture.orders.find(tx, first.id).value();
    });
    const auto newer = fixture.run([&](Transaction& tx) {
        auto second = fixture.orders.create(tx, limit());
        (void)fixture.orders.cancelByOms(tx, activeMarket, second.id);
        (void)fixture.orders.create(tx, marketBuy());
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
    const auto id =
        fixture.run([&](Transaction& tx) { return fixture.orders.create(tx, limit()).id; });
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
