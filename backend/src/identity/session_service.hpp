#pragma once

#include "db/session_repository.hpp"
#include "identity/token.hpp"

#include <chrono>
#include <cstdint>
#include <expected>
#include <functional>
#include <string_view>
#include <variant>

namespace exchange::identity {
    enum class AuthError {
        InvalidCredentials,
        InvalidToken,
        Overloaded,
        Internal
    };

    struct RateLimited {
            std::chrono::seconds retryAfter;
    };

    struct SessionTokens {
            Token access;
            Token refresh;
            std::int64_t expiresIn{};
            std::chrono::seconds refreshTtl{};
    };

    using AuthFailure = std::variant<AuthError, RateLimited, database::Status>;
    template <typename T> using AuthResult = std::expected<T, AuthFailure>;
    using SessionCompletion = std::function<void(AuthResult<SessionTokens>)>;
    using AuthenticationCompletion = std::function<void(AuthResult<AuthContext>)>;
    using LogoutCompletion = std::function<void(AuthResult<void>)>;

    class SessionService {
        private:
            database::SessionRepository& _repository;
            std::chrono::seconds _accessTtl;
            std::chrono::seconds _refreshTtl;

        public:
            SessionService(
                database::SessionRepository& repository,
                std::chrono::seconds accessTtl,
                std::chrono::seconds refreshTtl
            );

            void create(types::UserId userId, ClientInfo client, SessionCompletion done);
            void refresh(std::string_view token, SessionCompletion done);
            void authenticate(std::string_view token, AuthenticationCompletion done);
            void logout(std::string_view token, LogoutCompletion done);
    };
}
