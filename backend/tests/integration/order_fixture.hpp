#pragma once

#include "app/config.hpp"
#include "db/database.hpp"
#include "db/domain_sql.hpp"
#include "db/order_repository.hpp"
#include "db/reservation_repository.hpp"
#include "oms/admission.hpp"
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

namespace exchange::test::orders {
    using namespace exchange::types;
    using namespace std::chrono_literals;

    inline constexpr UserId buyer{-1};
    inline constexpr UserId seller{-2};
    inline constexpr MarketId activeMarket{-1};
    inline constexpr MarketId inactiveMarket{-2};

    inline Quantity quantity(std::string_view text) {
        return Quantity{Decimal::fromString(text)};
    }

    inline Price price(std::string_view text) {
        return Price{Decimal::fromString(text)};
    }

    inline Amount budget(std::string_view text) {
        return Amount{Decimal::fromString(text)};
    }

    inline app::DatabaseConfig testConfig() {
        auto config = test::databaseConfig();
        config.pool_size = 2;
        config.timeout = 10s;
        return config;
    }

    inline oms::PlaceOrder limit(UserId owner = seller) {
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

    inline oms::PlaceOrder marketBuy() {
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

    inline oms::Order acceptOrder(database::Transaction& tx, const oms::PlaceOrder& command) {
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
                      "0006_orders_market_history.sql",
                      "0010_simulation.sql",
                      "0011_order_requests.sql",
                      "0012_account_block.sql"}) {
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

            app::DatabaseConfig scopedConfig() const {
                auto config = testConfig();
                config.schema = _schema;
                return config;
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
