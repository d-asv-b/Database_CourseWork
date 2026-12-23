#include "api/http.hpp"

#include <drogon/HttpAppFramework.h>
#include <drogon/utils/Utilities.h>
#include <json/reader.h>
#include <spdlog/spdlog.h>

#include <algorithm>

namespace exchange::server::http {
    namespace {
        constexpr std::size_t max_api_body = 16 * 1024;
        constexpr std::size_t max_http_body = 64 * 1024;
        const std::string context_key = "exchange.http.context";
        const std::string correlation_header = "x-correlation-id";
        using Clock = std::chrono::steady_clock;

        struct RequestContext {
            std::string id;
            Clock::time_point started;
        };

        bool is_api_request(const drogon::HttpRequestPtr& request) {
            return request->path() == "/api/v1" || request->path().starts_with("/api/v1/");
        }

        bool valid_correlation_id(std::string_view id) {
            if (id.empty() || id.size() > 64) {
                return false;
            }
            return std::ranges::all_of(id, [](char c) {
                return (c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z')
                    || (c >= '0' && c <= '9') || c == '-' || c == '_' || c == '.';
            });
        }

        const RequestContext& context(const drogon::HttpRequestPtr& request) {
            const auto& attributes = request->attributes();
            if (!attributes->find(context_key)) {
                const auto& supplied = request->getHeader(correlation_header);
                attributes->insert(context_key, RequestContext{
                    valid_correlation_id(supplied) ? supplied : drogon::utils::getUuid(),
                    Clock::now()
                });
            }
            return attributes->get<RequestContext>(context_key);
        }

        drogon::HttpResponsePtr framework_error(drogon::HttpStatusCode status,
                                                const drogon::HttpRequestPtr& request) {
            switch (status) {
                case drogon::k400BadRequest:
                    return error(request, status, "BAD_REQUEST", "Invalid HTTP request.");
                case drogon::k404NotFound:
                    return error(request, status, "NOT_FOUND", "Route not found.");
                case drogon::k405MethodNotAllowed:
                    return error(request, status, "METHOD_NOT_ALLOWED", "Method is not allowed.");
                case drogon::k413RequestEntityTooLarge:
                    return error(request, status, "PAYLOAD_TOO_LARGE", "Request body is too large.");
                default:
                    return error(request, status, "HTTP_ERROR", "Request failed.");
            }
        }

        drogon::HttpResponsePtr database_error(const drogon::HttpRequestPtr& request,
                                               database::Status status) {
            using database::Status;
            switch (status) {
                case Status::Timeout:
                    return error(request, drogon::k504GatewayTimeout, "DB_TIMEOUT", "Database operation timed out.");
                case Status::Overloaded:
                    return error(request, drogon::k503ServiceUnavailable, "DB_OVERLOADED", "Database queue is full.");
                case Status::Unavailable:
                    return error(request, drogon::k503ServiceUnavailable, "DB_UNAVAILABLE", "Database is unavailable.");
                case Status::Retryable:
                    return error(request, drogon::k503ServiceUnavailable, "DB_RETRYABLE", "Transaction was rolled back.");
                case Status::Conflict:
                    return error(request, drogon::k409Conflict, "CONFLICT", "The operation conflicts with existing data.");
                case Status::Constraint:
                    return error(request, drogon::k422UnprocessableEntity, "CONSTRAINT_VIOLATION",
                                 "The operation violates a data constraint.");
                case Status::CommitUnknown:
                    return error(request, drogon::k500InternalServerError, "COMMIT_UNKNOWN",
                                 "Transaction outcome is unknown.");
                default:
                    return error(request, drogon::k500InternalServerError, "INTERNAL_ERROR", "Internal server error.");
            }
        }
    }

    void configure(const app::ServerConfig& config) {
        drogon::app()
            .setClientMaxBodySize(max_http_body)
            .setClientMaxMemoryBodySize(max_http_body)
            .setMaxConnectionNum(1024)
            .setPipeliningRequestsNumber(16)
            .setIdleConnectionTimeout(15)
            .enableCompressedRequest(false)
            .setCustomErrorHandler(framework_error)
            .setExceptionHandler([](const std::exception&, const drogon::HttpRequestPtr& request,
                                    Callback&& callback) {
                callback(error(request, drogon::k500InternalServerError, "INTERNAL_ERROR", "Internal server error."));
            })
            .registerSyncAdvice([](const drogon::HttpRequestPtr& request) -> drogon::HttpResponsePtr {
                context(request);
                if (is_api_request(request) && request->body().size() > max_api_body) {
                    return error(request, drogon::k413RequestEntityTooLarge, "PAYLOAD_TOO_LARGE",
                                 "Request body exceeds 16 KiB.");
                }
                return nullptr;
            })
            .registerPreSendingAdvice([allowed_origin = config.cors_origin](
                const drogon::HttpRequestPtr& request, const drogon::HttpResponsePtr& response
            ) {
                const auto& info = context(request);
                response->addHeader(correlation_header, info.id);
                if (is_api_request(request)) {
                    auto vary = response->getHeader("vary");
                    response->addHeader("vary", vary.empty() ? "Origin" : vary + ", Origin");
                    response->addHeader("cache-control", "no-store");
                    if (!allowed_origin.empty() && request->getHeader("origin") == allowed_origin) {
                        response->addHeader("access-control-allow-origin", allowed_origin);
                        response->addHeader("access-control-expose-headers", "X-Correlation-Id");
                    }
                }

                const auto elapsed = std::chrono::duration_cast<std::chrono::milliseconds>(
                    Clock::now() - info.started
                );
                const auto route = request->matchedPathPattern();
                const auto status = static_cast<int>(response->statusCode());
                spdlog::log(status >= 500 ? spdlog::level::err : spdlog::level::info,
                            "http method={} route={} status={} duration_ms={} correlation_id={}",
                            request->methodString(), route.empty() ? "<unmatched>" : route,
                            status, elapsed.count(), info.id);
            });
    }

    drogon::HttpResponsePtr error(const drogon::HttpRequestPtr& request,
                                  drogon::HttpStatusCode status,
                                  std::string_view code, std::string_view message) {
        const auto id = request ? context(request).id : drogon::utils::getUuid();
        Json::Value body;
        body["code"] = std::string(code);
        body["message"] = std::string(message);
        body["correlation_id"] = id;
        auto response = drogon::HttpResponse::newHttpJsonResponse(body);
        response->setStatusCode(status);
        response->addHeader(correlation_header, id);
        return response;
    }

    drogon::HttpResponsePtr preflight(const drogon::HttpRequestPtr& request,
                                      const std::string& allowed_origin, std::string_view allowed_method) {
        if (allowed_origin.empty() || request->getHeader("origin") != allowed_origin
            || request->getHeader("access-control-request-method") != allowed_method) {
            return error(request, drogon::k403Forbidden, "CORS_DENIED", "CORS preflight is not allowed.");
        }

        auto response = drogon::HttpResponse::newHttpResponse();
        response->setStatusCode(drogon::k204NoContent);
        response->addHeader("access-control-allow-methods", std::string(allowed_method));
        response->addHeader("access-control-allow-headers", "Content-Type, X-Correlation-Id");
        response->addHeader("vary", "Access-Control-Request-Method, Access-Control-Request-Headers");
        return response;
    }

    std::optional<Json::Value> parse_json(std::string_view body) {
        if (body.empty()) {
            return std::nullopt;
        }
        Json::CharReaderBuilder builder;
        Json::CharReaderBuilder::strictMode(&builder.settings_);
        builder["stackLimit"] = 16;
        const std::unique_ptr<Json::CharReader> reader(builder.newCharReader());
        Json::Value value;
        try {
            if (reader->parse(body.data(), body.data() + body.size(), &value, nullptr)) {
                return value;
            }
        }
        catch (const Json::Exception&) {
            // JsonCpp throws when the nesting limit is exceeded.
        }
        return std::nullopt;
    }

    void dispatch(database::Database& db, drogon::HttpRequestPtr request,
                  Callback callback, Query query) {
        auto result = std::make_shared<Json::Value>();
        db.submit(
            [query = std::move(query), result](database::Transaction& tx) {
                *result = query(tx);
            },
            [request = std::move(request), callback = std::move(callback), result](database::Status status) {
                if (status == database::Status::OK) {
                    callback(drogon::HttpResponse::newHttpJsonResponse(*result));
                }
                else {
                    callback(database_error(request, status));
                }
            }
        );
    }
}
