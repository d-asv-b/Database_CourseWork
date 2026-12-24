#pragma once

#include "app/config.hpp"

#include <cstdlib>
#include <stdexcept>

namespace exchange::test {
    inline app::DatabaseConfig databaseConfig() {
        const auto* url = std::getenv("EXCHANGE_TEST_DATABASE_URL");
        if (!url || !*url) {
            throw std::runtime_error("Run backend/test.sh or set EXCHANGE_TEST_DATABASE_URL");
        }

        app::DatabaseConfig config;
        config.connection_string = url;
        return config;
    }
}
