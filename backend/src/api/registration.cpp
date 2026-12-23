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
                auto input = http::parse_request(request, callback, dto::parseRegistration);
                if (!input) {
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
                    },
                    registrationError
                );
            }
        );
    }
}
