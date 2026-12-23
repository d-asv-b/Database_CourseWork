#pragma once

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
        REQUIRE(name.starts_with("exchange_test_"));
        REQUIRE(std::getenv("PGDATABASE") != nullptr);
        REQUIRE(std::getenv("POSTGRES_DB") != nullptr);
        REQUIRE(name == std::getenv("PGDATABASE"));
        REQUIRE(name == std::getenv("POSTGRES_DB"));
    }
}
