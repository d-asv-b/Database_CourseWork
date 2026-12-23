#pragma once

#include "db/database.hpp"

#include <drogon/HttpRequest.h>
#include <drogon/HttpResponse.h>
#include <json/value.h>

#include <optional>

namespace exchange::server::http {
    using Callback = std::function<void(const drogon::HttpResponsePtr&)>;
    using Query = std::function<Json::Value(database::Transaction&)>;

    void configure(const app::ServerConfig& config);
    drogon::HttpResponsePtr error(const drogon::HttpRequestPtr& request,
                                  drogon::HttpStatusCode status,
                                  std::string_view code, std::string_view message);
    drogon::HttpResponsePtr preflight(const drogon::HttpRequestPtr& request,
                                      const std::string& allowed_origin, std::string_view allowed_method);
    std::optional<Json::Value> parse_json(std::string_view body);
    void dispatch(database::Database& db, drogon::HttpRequestPtr request,
                  Callback callback, Query query);
}
