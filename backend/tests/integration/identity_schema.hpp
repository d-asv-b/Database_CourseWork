#pragma once

#include "app/config.hpp"
#include "db/database.hpp"
#include "db/status.hpp"

#include <chrono>
#include <exception>
#include <fstream>
#include <future>
#include <iterator>
#include <memory>
#include <string>
#include <unordered_map>

#include <catch2/catch_test_macros.hpp>
#include <pqxx/pqxx>

namespace exchange::test {
    class IdentitySchema {
        public:
            pqxx::connection admin;
            std::string name;

            explicit IdentitySchema(const app::DatabaseConfig& config)
                : admin(
                      std::unordered_map<std::string, std::string>{
                          {"host", config.host},
                          {"port", std::to_string(config.port)},
                          {"dbname", config.name},
                          {"user", config.user},
                          {"password", config.password}
                      }
                  ) {
                pqxx::work tx(admin);
                name = "identity_test_" +
                       tx.exec("SELECT pg_backend_pid()").one_row()[0].as<std::string>();
                tx.exec("CREATE SCHEMA " + name);
                tx.exec("SET search_path TO " + name);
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
                    tx.exec("DROP SCHEMA " + name + " CASCADE");
                    tx.commit();
                }
                catch (const std::exception& error) {
                    WARN("Failed to remove " << name << ": " << error.what());
                }
            }

            // SET search_path действует на одно соединение. У db должен быть один рабочий поток.
            void connect(database::Database& db) {
                db.connect();
                auto ready = std::make_shared<std::promise<database::Status>>();
                auto result = ready->get_future();
                db.submit(
                    [schema = name](database::Transaction& tx) {
                        tx.exec("SET search_path TO " + schema);
                    },
                    [ready](database::Status status) { ready->set_value(status); }
                );
                REQUIRE(result.wait_for(std::chrono::seconds{5}) == std::future_status::ready);
                REQUIRE(result.get() == database::Status::OK);
            }
    };
}
