#include "session_service.hpp"

#include <memory>
#include <utility>

namespace exchange::identity {
    namespace {
        // Храним исходные токены только до подтверждения транзакции.
        auto
        issued(std::shared_ptr<SessionTokens> tokens, AuthError denied, SessionCompletion done) {
            return [tokens = std::move(tokens), denied, done = std::move(done)](
                       std::expected<database::SessionLifetime, database::Status> result
                   ) mutable {
                if (!result) {
                    done(std::unexpected(result.error()));
                }
                else if (result->accessSeconds <= 0) {
                    done(std::unexpected(denied));
                }
                else {
                    tokens->expiresIn = result->accessSeconds;
                    tokens->refreshTtl = std::chrono::seconds{result->refreshSeconds};
                    done(std::move(*tokens));
                }
            };
        }

        auto generateTokens() {
            return std::make_shared<SessionTokens>(Token::generate(), Token::generate());
        }
    }

    SessionService::SessionService(
        database::SessionRepository& repository,
        std::chrono::seconds accessTtl,
        std::chrono::seconds refreshTtl
    )
        : _repository(repository), _accessTtl(accessTtl), _refreshTtl(refreshTtl) {}

    void SessionService::create(types::UserId userId, ClientInfo client, SessionCompletion done) {
        auto tokens = generateTokens();
        _repository.create(
            userId,
            std::move(client),
            Token::hash(tokens->access.view()),
            Token::hash(tokens->refresh.view()),
            _accessTtl,
            _refreshTtl,
            issued(tokens, AuthError::InvalidCredentials, std::move(done))
        );
    }

    void SessionService::refresh(std::string_view token, SessionCompletion done) {
        if (!Token::valid(token)) {
            done(std::unexpected(AuthError::InvalidToken));
            return;
        }
        auto tokens = generateTokens();
        _repository.rotate(
            Token::hash(token),
            Token::hash(tokens->access.view()),
            Token::hash(tokens->refresh.view()),
            _accessTtl,
            issued(tokens, AuthError::InvalidToken, std::move(done))
        );
    }

    void SessionService::authenticate(std::string_view token, AuthenticationCompletion done) {
        if (!Token::valid(token)) {
            done(std::unexpected(AuthError::InvalidToken));
            return;
        }
        _repository.authenticate(Token::hash(token), [done = std::move(done)](auto result) {
            if (!result) {
                done(std::unexpected(result.error()));
            }
            else if (!*result) {
                done(std::unexpected(AuthError::InvalidToken));
            }
            else {
                done(std::move(**result));
            }
        });
    }

    void SessionService::logout(std::string_view token, LogoutCompletion done) {
        if (!Token::valid(token)) {
            done({});
            return;
        }
        _repository.revoke(Token::hash(token), [done = std::move(done)](auto result) {
            if (!result) {
                done(std::unexpected(result.error()));
                return;
            }

            done({});
        });
    }
}
