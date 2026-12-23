#pragma once

#include <cstdlib>
#include <string_view>

#include <catch2/catch_test_macros.hpp>

namespace exchange::tests {
    inline void requireTestDatabase() {
        const auto* database = std::getenv("PGDATABASE");
        const auto* configured = std::getenv("POSTGRES_DB");
        if (!database || !configured || !std::string_view(database).starts_with("exchange_test_") ||
            std::string_view(database) != configured) {
            SKIP("Run backend/test.sh --integration to create an isolated database");
        }
    }
}
