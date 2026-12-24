#pragma once

#include "app/config.hpp"
#include "db/identity_repository.hpp"
#include "identity/auth.hpp"
#include "identity/login_rate_limiter.hpp"
#include "identity/password.hpp"
#include "identity/password_hasher.hpp"
#include "identity/session_service.hpp"

#include <string>

namespace exchange::identity {
    struct LoginInput {
            std::string email;
            Password password;
    };

    class AuthenticationService {
        private:
            database::IdentityRepository& _repository;
            SessionService& _sessions;
            PasswordHasher& _hasher;
            LoginRateLimiter _limiter;

        public:
            AuthenticationService(
                database::IdentityRepository& repository,
                SessionService& sessions,
                PasswordHasher& hasher,
                const app::AuthConfig& config
            );

            void login(LoginInput input, ClientInfo client, SessionCompletion done);
    };
}
