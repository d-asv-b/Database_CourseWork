#pragma once

#include "db/status.hpp"
#include "domain/id.hpp"

#include <expected>
#include <functional>
#include <string>

namespace exchange::database {
    class Database;

    class IdentityRepository {
        private:
            Database& _db;

        public:
            using RegistrationResult = std::expected<types::UserId, Status>;
            using RegistrationCompletion = std::function<void(RegistrationResult)>;

            explicit IdentityRepository(Database& db);
            void createTrader(
                std::string email,
                std::string name,
                std::string passwordHash,
                RegistrationCompletion done
            );
    };
}
