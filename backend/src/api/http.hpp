#pragma once

#include "app/config.hpp"
#include "db/status.hpp"

#include <drogon/HttpRequest.h>
#include <drogon/HttpResponse.h>
#include <json/value.h>

#include <exception>
#include <functional>
#include <optional>
#include <utility>

namespace exchange::server::http {
    using Callback = std::function<void(const drogon::HttpResponsePtr&)>;
    using Handler = std::function<void(const drogon::HttpRequestPtr&, Callback&&)>;

    void configure(const app::ServerConfig& config);
    void register_route(const std::string& path, drogon::HttpMethod method, Handler handler);
    drogon::HttpResponsePtr json_response(const Json::Value& body, drogon::HttpStatusCode status);
    drogon::HttpResponsePtr error(const drogon::HttpRequestPtr& request,
                                  drogon::HttpStatusCode status,
                                  std::string_view code, std::string_view message);
    drogon::HttpResponsePtr database_error(const drogon::HttpRequestPtr& request, database::Status status);
    std::optional<Json::Value> parse_json(std::string_view body);

    template<typename Operation, typename Render>
    void dispatch(drogon::HttpRequestPtr request, Callback callback, Operation operation, Render render) {
        operation(
            [request = std::move(request), callback = std::move(callback),
             render = std::move(render)](auto result) mutable {
                if (!result) {
                    callback(database_error(request, result.error()));
                    return;
                }

                drogon::HttpResponsePtr response;
                try {
                    response = render(*result);
                }
                catch (const std::exception&) {
                    response = error(request, drogon::k500InternalServerError, "INTERNAL_ERROR",
                                     "Internal server error.");
                }
                callback(response);
            }
        );
    }
}
