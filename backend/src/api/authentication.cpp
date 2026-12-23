#include "authentication.hpp"

#include "api/authorization.hpp"
#include "api/domain_json.hpp"
#include "api/dto/login.hpp"
#include "api/http.hpp"
#include "identity/auth.hpp"
#include "identity/session_service.hpp"

#include <chrono>
#include <cstddef>
#include <string>
#include <utility>

#include <drogon/Cookie.h>
#include <drogon/HttpResponse.h>
#include <json/value.h>

namespace exchange::server {
    namespace {
        constexpr auto cookieName = "refresh_token";
        constexpr auto cookiePath = "/api/v1/auth";
        constexpr auto csrfHeader = "X-CSRF-Protection";
        constexpr std::size_t maxUserAgentLength = 256;

        // Куки отправляются только доверенным origin, поэтому поддельный запрос
        // с чужого сайта отклоняется до обращения к базе и проверки пароля.
        bool csrfValid(const drogon::HttpRequestPtr& request, const std::string& allowedOrigin) {
            return !allowedOrigin.empty() && request->getHeader("origin") == allowedOrigin &&
                   request->getHeader(csrfHeader) == "1";
        }

        drogon::HttpResponsePtr csrfRejected(const drogon::HttpRequestPtr& request) {
            return http::error(
                request,
                drogon::k403Forbidden,
                "CSRF_VALIDATION_FAILED",
                "Request origin or CSRF header is not allowed."
            );
        }

        // Срок жизни cookie определяет сервер, клиент не может продлить сессию сверх него.
        drogon::Cookie refreshCookie(std::string value, bool secure, std::chrono::seconds ttl) {
            drogon::Cookie cookie{cookieName, std::move(value)};

            cookie.setHttpOnly(true);
            cookie.setSecure(secure);
            cookie.setSameSite(drogon::Cookie::SameSite::kStrict);
            cookie.setPath(cookiePath);
            cookie.setMaxAge(static_cast<int>(ttl.count()));

            return cookie;
        }

        identity::ClientInfo clientInfo(const drogon::HttpRequestPtr& request) {
            auto userAgent = request->getHeader("user-agent");
            if (userAgent.size() > maxUserAgentLength) {
                userAgent.resize(maxUserAgentLength);
            }

            return {request->peerAddr().toIp(), std::move(userAgent)};
        }

        // Сырой refresh-токен уходит только в cookie, в теле ответа остаётся access.
        drogon::HttpResponsePtr issuedResponse(
            const identity::SessionTokens& tokens,
            bool secureCookie,
            std::chrono::seconds refreshTtl
        ) {
            Json::Value body;
            body["access_token"] = std::string{tokens.access.view()};
            body["token_type"] = "Bearer";
            body["expires_in"] = static_cast<Json::Int64>(tokens.expiresIn);

            auto response = http::json_response(body, drogon::k200OK);
            response->addCookie(
                refreshCookie(std::string{tokens.refresh.view()}, secureCookie, refreshTtl)
            );

            return response;
        }
    }

    void registerAuthenticationRoutes(
        identity::AuthenticationService& login,
        identity::SessionService& sessions,
        const app::ServerConfig& config,
        bool secureCookie,
        std::chrono::seconds refreshTtl
    ) {
        const auto allowedOrigin = config.cors_origin;

        http::register_route(
            "/api/v1/auth/login",
            drogon::Post,
            [&login,
             allowedOrigin,
             secureCookie,
             refreshTtl](const drogon::HttpRequestPtr& request, http::Callback&& callback) {
                if (!csrfValid(request, allowedOrigin)) {
                    callback(csrfRejected(request));
                    return;
                }

                auto input = http::parse_request(request, callback, dto::parseLogin);
                // Не держим пароль в теле запроса дольше, чем нужно для разбора DTO.
                request->setBody(std::string{});
                if (!input) {
                    return;
                }

                login.login(
                    std::move(*input),
                    clientInfo(request),
                    [request, callback = std::move(callback), secureCookie, refreshTtl](
                        identity::AuthResult<identity::SessionTokens> result
                    ) mutable {
                        if (!result) {
                            callback(authError(request, result.error()));
                            return;
                        }

                        callback(issuedResponse(*result, secureCookie, refreshTtl));
                    }
                );
            }
        );

        http::register_route(
            "/api/v1/auth/refresh",
            drogon::Post,
            [&sessions,
             allowedOrigin,
             secureCookie,
             refreshTtl](const drogon::HttpRequestPtr& request, http::Callback&& callback) {
                if (!csrfValid(request, allowedOrigin)) {
                    callback(csrfRejected(request));
                    return;
                }

                const auto refresh = request->getCookie(cookieName);
                if (refresh.empty()) {
                    callback(authError(request, identity::AuthError::InvalidToken));
                    return;
                }

                sessions.refresh(
                    refresh,
                    [request, callback = std::move(callback), secureCookie, refreshTtl](
                        identity::AuthResult<identity::SessionTokens> result
                    ) mutable {
                        if (!result) {
                            callback(authError(request, result.error()));
                            return;
                        }

                        callback(issuedResponse(*result, secureCookie, refreshTtl));
                    }
                );
            }
        );

        http::register_route(
            "/api/v1/auth/logout",
            drogon::Post,
            [&sessions,
             allowedOrigin,
             secureCookie](const drogon::HttpRequestPtr& request, http::Callback&& callback) {
                if (!csrfValid(request, allowedOrigin)) {
                    callback(csrfRejected(request));
                    return;
                }

                const auto refresh = request->getCookie(cookieName);
                sessions.logout(
                    refresh,
                    [request,
                     callback = std::move(callback),
                     secureCookie](identity::AuthResult<void> result) mutable {
                        if (!result) {
                            callback(authError(request, result.error()));
                            return;
                        }

                        auto response = drogon::HttpResponse::newHttpResponse();
                        response->setStatusCode(drogon::k204NoContent);
                        response->addCookie(
                            refreshCookie(std::string{}, secureCookie, std::chrono::seconds::zero())
                        );
                        callback(response);
                    }
                );
            }
        );

        http::register_route(
            "/api/v1/auth/me",
            drogon::Get,
            requireAuthentication(
                sessions,
                [](const drogon::HttpRequestPtr&,
                   const identity::AuthContext& auth,
                   http::Callback&& callback) {
                    Json::Value roles{Json::arrayValue};
                    for (const auto& role : auth.roles) {
                        roles.append(role);
                    }

                    Json::Value body;
                    body["id"] = toJson(auth.userId);
                    body["email"] = auth.email;
                    body["name"] = auth.name;
                    body["roles"] = std::move(roles);
                    body["permissions"] = static_cast<Json::UInt>(auth.permissions);

                    callback(http::json_response(body, drogon::k200OK));
                }
            )
        );
    }
}
