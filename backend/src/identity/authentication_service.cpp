#include "authentication_service.hpp"

#include "domain/id.hpp"
#include "identity/email.hpp"

#include <cstddef>
#include <expected>
#include <memory>
#include <optional>
#include <string>
#include <utility>

namespace exchange::identity {
    AuthenticationService::AuthenticationService(
        database::IdentityRepository& repository,
        SessionService& sessions,
        PasswordHasher& hasher,
        const app::AuthConfig& config
    )
        : _repository(repository), _sessions(sessions), _hasher(hasher), _limiter(config) {}

    void AuthenticationService::login(LoginInput input, ClientInfo client, SessionCompletion done) {
        constexpr std::size_t maxPasswordBytes = 128 * 4;
        const auto size = input.password.view().size();
        if (size == 0 || size > maxPasswordBytes || !normalizeEmail(input.email)) {
            input.password.clear();
            done(std::unexpected(AuthError::InvalidCredentials));
            return;
        }

        const auto retryAfter = _limiter.retryAfter(client.ip, input.email);
        if (retryAfter.count() > 0) {
            input.password.clear();
            done(std::unexpected(RateLimited{retryAfter}));
            return;
        }

        _repository.findCredentials(
            std::move(input.email),
            [&hasher = _hasher,
             &sessions = _sessions,
             password = std::make_shared<Password>(std::move(input.password)),
             client = std::move(client),
             done = std::move(done)](
                std::expected<std::optional<database::Credentials>, database::Status> result
            ) mutable {
                if (!result) {
                    password->clear();
                    done(std::unexpected(result.error()));
                    return;
                }

                std::optional<types::UserId> activeUser;
                std::optional<std::string> hash;
                if (auto& credentials = *result) {
                    // Заблокированная учётная запись проходит ту же проверку пароля.
                    hash = std::move(credentials->passwordHash);
                    if (credentials->active) {
                        activeUser = credentials->userId;
                    }
                }

                hasher.verify(
                    std::move(*password),
                    std::move(hash),
                    [&sessions, activeUser, client = std::move(client), done = std::move(done)](
                        PasswordVerifyResult verified
                    ) mutable {
                        if (!verified) {
                            const auto error = verified.error() == PasswordHashError::Overloaded
                                                   ? AuthError::Overloaded
                                                   : AuthError::Internal;
                            done(std::unexpected(error));
                        }
                        else if (!*verified || !activeUser) {
                            done(std::unexpected(AuthError::InvalidCredentials));
                        }
                        else {
                            sessions.create(*activeUser, std::move(client), std::move(done));
                        }
                    }
                );
            }
        );
    }
}
