#pragma once

#include "db/status.hpp"
#include "domain/value.hpp"

#include <expected>

namespace exchange::database {
    class Database;

    struct EchoResult {
        std::int64_t id;
        types::Decimal amount;
        types::Timestamp checked_at;
    };

    class DemoRepository {
        private:
            Database& _db;

        public:
            using EchoCompletion = std::function<void(std::expected<EchoResult, Status>)>;

            explicit DemoRepository(Database& db);
            void echo(std::int64_t id, types::Decimal amount, EchoCompletion done);
    };
}
