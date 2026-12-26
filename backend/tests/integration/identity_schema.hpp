#pragma once

#include "app/config.hpp"

#include <exception>
#include <fstream>
#include <iterator>
#include <string>

#include <catch2/catch_test_macros.hpp>
#include <pqxx/pqxx>

namespace exchange::test {
    class IdentitySchema {
        public:
            pqxx::connection admin;
            app::DatabaseConfig config;

            explicit IdentitySchema(const app::DatabaseConfig& settings, bool finance = false)
                : admin(settings.connection_string), config(settings) {
                pqxx::work tx(admin);
                config.schema = "identity_test_" +
                                tx.exec("SELECT pg_backend_pid()").one_row()[0].as<std::string>();
                tx.exec("CREATE SCHEMA " + config.schema);
                tx.exec("SET search_path TO " + config.schema);
                auto apply = [&](const char* file) {
                    std::ifstream stream(std::string(MIGRATIONS_DIR) + "/" + file);
                    REQUIRE(stream.is_open());
                    tx.exec(std::string(std::istreambuf_iterator<char>{stream}, {}));
                };
                apply("0002_identity.sql");
                apply("0004_trader_role.sql");
                apply("0007_admin_role.sql");
                if (finance) {
                    apply("0003_trading.sql");
                    apply("0005_finance.sql");
                    apply("0008_open_orders_by_market.sql");
                    apply("0010_simulation.sql");
                    apply("0011_order_requests.sql");
                    apply("0012_account_block.sql");
                }
                tx.commit();
            }

            ~IdentitySchema() {
                try {
                    pqxx::work tx(admin);
                    tx.exec("DROP SCHEMA " + config.schema + " CASCADE");
                    tx.commit();
                }
                catch (const std::exception& error) {
                    WARN("Failed to remove " << config.schema << ": " << error.what());
                }
            }
    };
}
