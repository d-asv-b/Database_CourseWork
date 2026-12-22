#pragma once

#include "../app/config.hpp"

#include <optional>
#include <pqxx/connection>

namespace exchange::database {
    class Database {
        private:
            app::DatabaseConfig _config;
            std::optional<pqxx::connection> _conn;

        public:
            explicit Database(const app::DatabaseConfig& config);

            void connect();
            void disconnect();

            bool is_ready();
    };
}
