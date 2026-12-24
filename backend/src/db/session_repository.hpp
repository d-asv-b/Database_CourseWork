#pragma once

#include "db/status.hpp"
#include "domain/id.hpp"
#include "identity/auth.hpp"

#include <chrono>
#include <cstdint>
#include <expected>
#include <functional>
#include <optional>
#include <string>

namespace exchange::database {
    class Database;

    struct SessionLifetime {
            std::int64_t accessSeconds{};
            std::int64_t refreshSeconds{};
    };

    class SessionRepository {
        private:
            Database& _db;

        public:
            template <typename T> using Completion = std::function<void(std::expected<T, Status>)>;

            explicit SessionRepository(Database& db);

            // Остаток времени в целых секундах. Нулевые сроки означают отказ.
            void create(
                types::UserId userId,
                identity::ClientInfo client,
                std::string accessHash,
                std::string refreshHash,
                std::chrono::seconds accessTtl,
                std::chrono::seconds refreshTtl,
                Completion<SessionLifetime> done
            );

            // Заменяет оба хеша в одной транзакции и сохраняет исходный срок сессии.
            void rotate(
                std::string oldRefreshHash,
                std::string accessHash,
                std::string refreshHash,
                std::chrono::seconds accessTtl,
                Completion<SessionLifetime> done
            );

            void authenticate(
                std::string accessHash,
                Completion<std::optional<identity::AuthContext>> done
            );

            void revoke(std::string refreshHash, Completion<bool> done);
    };
}
