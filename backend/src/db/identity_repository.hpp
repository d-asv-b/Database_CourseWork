#pragma once

#include "db/status.hpp"
#include "domain/id.hpp"

#include <expected>
#include <functional>
#include <optional>
#include <string>

namespace exchange::database {
    class Database;

    struct Credentials {
            types::UserId userId;
            std::string passwordHash;
            bool active;
    };

    class IdentityRepository {
        private:
            Database& _db;

        public:
            using RegistrationResult = std::expected<types::UserId, Status>;
            using RegistrationCompletion = std::function<void(RegistrationResult)>;

            using CredentialsCompletion =
                std::function<void(std::expected<std::optional<Credentials>, Status>)>;

            explicit IdentityRepository(Database& db);
            void findCredentials(std::string email, CredentialsCompletion done);
            void createTrader(
                std::string email,
                std::string name,
                std::string passwordHash,
                RegistrationCompletion done
            );
    };
}
