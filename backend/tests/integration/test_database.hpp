#pragma once

#include "app/config.hpp"

#include <cstdlib>
#include <string_view>

#include <catch2/catch_test_macros.hpp>

namespace exchange::tests {
    inline void requireTestDatabase() {
        const auto* expected = std::getenv("EXCHANGE_TEST_DB");
        if (!expected) {
            SKIP("Run backend/test.sh --integration to create an isolated database");
        }

        const std::string_view name{expected};
        const auto* pgDatabase = std::getenv("PGDATABASE");
        const auto* postgresDb = std::getenv("POSTGRES_DB");
        REQUIRE(name.starts_with("exchange_test_"));
        REQUIRE(pgDatabase != nullptr);
        REQUIRE(postgresDb != nullptr);
        REQUIRE(name == pgDatabase);
        REQUIRE(name == postgresDb);
    }
}

namespace exchange::test {
    inline app::DatabaseConfig databaseConfig() {
        tests::requireTestDatabase();

        // libpq получает PGHOST, PGPORT, PGUSER и PGDATABASE от with_database.sh.
        app::DatabaseConfig config;
        config.connection_string = "connect_timeout=5";
        return config;
    }
}
