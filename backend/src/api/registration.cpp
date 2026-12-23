#include "registration.hpp"

#include "api/domain_json.hpp"
#include "api/dto/registration.hpp"
#include "api/http.hpp"
#include "identity/registration_service.hpp"

#include <chrono>
#include <memory>
#include <mutex>
#include <string>
#include <unordered_map>
#include <utility>

namespace exchange::server {
    namespace {
        class RegistrationRateLimit {
            private:
                using Clock = std::chrono::steady_clock;
                std::mutex _mutex;
                Clock::time_point _expires{};
                unsigned _total = 0;
                std::unordered_map<std::string, unsigned> _byPeer;

            public:
                unsigned retryAfter(const std::string& peer) {
                    std::lock_guard lock(_mutex);
                    const auto now = Clock::now();
                    if (now >= _expires) {
                        _expires = now + std::chrono::minutes(1);
                        _total = 0;
                        _byPeer.clear();
                    }
                    // Общий предел также ограничивает число записей об адресах.
                    const auto retry =
                        std::chrono::ceil<std::chrono::seconds>(_expires - now).count();
                    if (_total >= 60) {
                        return static_cast<unsigned>(retry);
                    }
                    auto& requests = _byPeer[peer];
                    if (requests >= 5) {
                        return static_cast<unsigned>(retry);
                    }
                    ++requests;
                    ++_total;
                    return 0;
                }
        };
    }

    void registerIdentityRoute(identity::RegistrationService& service) {
        http::register_route(
            "/api/v1/auth/register",
            drogon::Post,
            [&service, limit = std::make_shared<RegistrationRateLimit>()](
                const drogon::HttpRequestPtr& request,
                http::Callback&& callback
            ) {
                // Адрес берём у TCP-соединения. Клиентские заголовки его не подменяют.
                const auto retry = limit->retryAfter(request->peerAddr().toIp());
                if (retry != 0) {
                    auto response = http::error(
                        request,
                        drogon::k429TooManyRequests,
                        "REGISTRATION_RATE_LIMIT",
                        "Too many registration requests."
                    );
                    response->addHeader("retry-after", std::to_string(retry));
                    callback(response);
                    return;
                }

                const auto& encoding = request->getHeader("content-encoding");
                if (request->contentType() != drogon::CT_APPLICATION_JSON ||
                    (!encoding.empty() && encoding != "identity")) {
                    callback(
                        http::error(
                            request,
                            drogon::k415UnsupportedMediaType,
                            "UNSUPPORTED_MEDIA_TYPE",
                            "Expected an uncompressed application/json request."
                        )
                    );
                    return;
                }

                auto json = http::parse_json(request->body());
                // Исходное тело больше не нужно асинхронному обработчику.
                request->setBody(std::string{});
                if (!json) {
                    callback(
                        http::error(
                            request,
                            drogon::k400BadRequest,
                            "INVALID_JSON",
                            "Invalid JSON body."
                        )
                    );
                    return;
                }

                auto input = dto::parseRegistration(*json);
                json.reset();
                if (!input) {
                    callback(
                        http::error(
                            request,
                            drogon::k400BadRequest,
                            "INVALID_DTO",
                            "Expected email, name and password as strings."
                        )
                    );
                    return;
                }

                http::dispatch(
                    request,
                    std::move(callback),
                    [&service, input = std::move(*input)](auto done) mutable {
                        service.registerUser(std::move(input), std::move(done));
                    },
                    [](types::UserId id) {
                        Json::Value body;
                        body["id"] = toJson(id);
                        return http::json_response(body, drogon::k201Created);
                    }
                );
            }
        );
    }
}
