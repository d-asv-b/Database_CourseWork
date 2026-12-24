#include "authorization.hpp"

#include "app/metrics.hpp"

#include "db/status.hpp"

#include <algorithm>
#include <atomic>
#include <exception>
#include <memory>
#include <string_view>
#include <utility>
#include <variant>

namespace exchange::server {
    void registerMetricsRoute(identity::SessionService& sessions) {
        http::register_route(
            "/api/v1/metrics",
            drogon::Get,
            requireRole(
                sessions,
                "ADMIN",
                [](const drogon::HttpRequestPtr&,
                   const identity::AuthContext&,
                   http::Callback&& reply) {
                    reply(http::json_response(metrics::snapshot(), drogon::k200OK));
                }
            )
        );
    }

    namespace {
        std::string_view bearerToken(std::string_view header) {
            constexpr std::string_view scheme = "bearer";
            if (header.size() <= scheme.size() || header[scheme.size()] != ' ' ||
                !std::ranges::equal(
                    header.substr(0, scheme.size()),
                    scheme,
                    [](char byte, char expected) {
                        return byte == expected || byte == expected - ('a' - 'A');
                    }
                )) {
                return {};
            }

            header.remove_prefix(scheme.size() + 1);
            const auto tokenStart = header.find_first_not_of(' ');
            return tokenStart == std::string_view::npos ? std::string_view{}
                                                        : header.substr(tokenStart);
        }

        drogon::HttpResponsePtr unauthorized(
            const drogon::HttpRequestPtr& request,
            std::string_view code,
            std::string_view message
        ) {
            auto response = http::error(request, drogon::k401Unauthorized, code, message);
            response->addHeader("www-authenticate", "Bearer");
            return response;
        }

        template <typename CanAccess>
        http::Handler requireAccess(
            identity::SessionService& sessions,
            CanAccess canAccess,
            ProtectedHandler handler
        ) {
            return requireAuthentication(
                sessions,
                [canAccess = std::move(canAccess), handler = std::move(handler)](
                    const drogon::HttpRequestPtr& request,
                    const identity::AuthContext& auth,
                    http::Callback&& callback
                ) {
                    if (!canAccess(auth)) {
                        callback(
                            http::error(
                                request,
                                drogon::k403Forbidden,
                                "FORBIDDEN",
                                "Access denied."
                            )
                        );
                        return;
                    }

                    handler(request, auth, std::move(callback));
                }
            );
        }
    }

    drogon::HttpResponsePtr
    authError(const drogon::HttpRequestPtr& request, const identity::AuthFailure& failure) {
        if (const auto* status = std::get_if<database::Status>(&failure)) {
            return http::database_error(request, *status);
        }

        if (const auto* limit = std::get_if<identity::RateLimited>(&failure)) {
            auto response = http::error(
                request,
                drogon::k429TooManyRequests,
                "RATE_LIMITED",
                "Too many login attempts."
            );
            response->addHeader("retry-after", std::to_string(limit->retryAfter.count()));

            return response;
        }

        using identity::AuthError;
        switch (std::get<AuthError>(failure)) {
            case AuthError::InvalidCredentials:
                return unauthorized(request, "INVALID_CREDENTIALS", "Invalid email or password.");
            case AuthError::InvalidToken:
                return unauthorized(
                    request,
                    "INVALID_TOKEN",
                    "Session token is missing or invalid."
                );
            case AuthError::Overloaded:
                return http::error(
                    request,
                    drogon::k503ServiceUnavailable,
                    "AUTH_OVERLOADED",
                    "Authentication queue is full."
                );
            case AuthError::Internal:
                break;
        }

        return http::error(
            request,
            drogon::k500InternalServerError,
            "INTERNAL_ERROR",
            "Internal server error."
        );
    }

    http::Handler
    requireAuthentication(identity::SessionService& sessions, ProtectedHandler handler) {
        return [&sessions, handler = std::move(handler)](
                   const drogon::HttpRequestPtr& request,
                   http::Callback&& callback
               ) {
            const auto token = bearerToken(request->getHeader("authorization"));
            if (token.empty()) {
                callback(authError(request, identity::AuthError::InvalidToken));
                return;
            }

            metrics::Trace trace(http::correlationId(request));
            sessions.authenticate(
                token,
                [request, callback = std::move(callback), handler](auto result) mutable {
                    if (!result) {
                        callback(authError(request, result.error()));
                        return;
                    }

                    // Обработчик может передать callback фоновой операции и выбросить исключение.
                    auto respond =
                        [sent = std::make_shared<std::atomic_flag>(),
                         callback = std::move(callback)](const drogon::HttpResponsePtr& response) {
                            if (!sent->test_and_set()) {
                                callback(response);
                            }
                        };
                    try {
                        handler(request, *result, respond);
                    }
                    catch (const std::exception&) {
                        respond(authError(request, identity::AuthError::Internal));
                    }
                }
            );
        };
    }

    http::Handler requirePermission(
        identity::SessionService& sessions,
        identity::Permission permission,
        ProtectedHandler handler
    ) {
        return requireAccess(
            sessions,
            [permission](const identity::AuthContext& auth) {
                return auth.hasPermission(permission);
            },
            std::move(handler)
        );
    }

    http::Handler
    requireRole(identity::SessionService& sessions, std::string role, ProtectedHandler handler) {
        return requireAccess(
            sessions,
            [role = std::move(role)](const identity::AuthContext& auth) {
                return auth.hasRole(role);
            },
            std::move(handler)
        );
    }
}
