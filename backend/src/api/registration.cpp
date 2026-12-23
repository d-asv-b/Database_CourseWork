#include "registration.hpp"

#include "api/domain_json.hpp"
#include "api/dto/registration.hpp"
#include "api/http.hpp"

#include <utility>

namespace exchange::server {
    void registerIdentityRoute(identity::RegistrationService& service) {
        http::register_route(
            "/api/v1/auth/register",
            drogon::Post,
            [&service](const drogon::HttpRequestPtr& request, http::Callback&& callback) {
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

                const auto json = http::parse_json(request->body());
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
