#pragma once

#include "app/config.hpp"
#include "db/status.hpp"

#include <drogon/HttpRequest.h>
#include <drogon/HttpResponse.h>
#include <json/value.h>

#include <exception>
#include <expected>
#include <functional>
#include <optional>
#include <string_view>
#include <utility>

namespace exchange::server::http {
    using Callback = std::function<void(const drogon::HttpResponsePtr&)>;
    using Handler = std::function<void(const drogon::HttpRequestPtr&, Callback&&)>;

    const std::string& correlationId(const drogon::HttpRequestPtr& request);
    void configure(const app::ServerConfig& config);
    void register_route(const std::string& path, drogon::HttpMethod method, Handler handler);
    drogon::HttpResponsePtr json_response(const Json::Value& body, drogon::HttpStatusCode status);
    drogon::HttpResponsePtr error(const drogon::HttpRequestPtr& request,
                                  drogon::HttpStatusCode status,
                                  std::string_view code, std::string_view message);
    drogon::HttpResponsePtr database_error(const drogon::HttpRequestPtr& request, database::Status status);
    std::optional<Json::Value> parse_json_body(
        const drogon::HttpRequestPtr& request,
        const Callback& callback
    );

    // При ошибке ответ уже отправлен через callback.
    template<typename T>
    std::optional<T> parse_request(
        const drogon::HttpRequestPtr& request,
        const Callback& callback,
        std::expected<T, std::string_view> (*parser)(const Json::Value&)
    ) {
        const auto json = parse_json_body(request, callback);
        if (!json) {
            return std::nullopt;
        }

        auto input = parser(*json);
        if (!input) {
            callback(error(request, drogon::k400BadRequest, "INVALID_DTO", input.error()));
            return std::nullopt;
        }

        return std::move(*input);
    }

    template<typename Operation, typename Render, typename RenderError = decltype(&database_error)>
    void dispatch(
        drogon::HttpRequestPtr request,
        Callback callback,
        Operation operation,
        Render render,
        RenderError renderError = database_error
    ) {
        operation(
            [request = std::move(request), callback = std::move(callback),
             render = std::move(render), renderError = std::move(renderError)](auto result) mutable {
                if (!result) {
                    callback(renderError(request, result.error()));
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
