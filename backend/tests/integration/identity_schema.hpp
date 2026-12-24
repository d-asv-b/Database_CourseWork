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

            explicit IdentitySchema(const app::DatabaseConfig& settings)
                : admin(settings.connection_string), config(settings) {
                pqxx::work tx(admin);
                config.schema = "identity_test_" +
                                tx.exec("SELECT pg_backend_pid()").one_row()[0].as<std::string>();
                tx.exec("CREATE SCHEMA " + config.schema);
                tx.exec("SET search_path TO " + config.schema);
                for (const auto* file :
                     {"0002_identity.sql", "0004_trader_role.sql", "0006_admin_role.sql"}) {
                    std::ifstream stream(std::string(MIGRATIONS_DIR) + "/" + file);
                    REQUIRE(stream.is_open());
                    tx.exec(std::string(std::istreambuf_iterator<char>{stream}, {}));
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
