#include "api.hpp"

#include "api/domain_json.hpp"
#include "db/domain_sql.hpp"

#include <drogon/HttpAppFramework.h>

namespace exchange::server {
    namespace {
        constexpr auto echo_path = "/api/v1/demo/echo";

        struct EchoRequest {
            std::int64_t id{};
            types::Decimal amount;
        };
    }

    API::API(const app::ServerConfig& config, database::Database& db)
        : _config(config), _db(db) {}

    void API::initialize() {
        drogon::app()
            .addListener(_config.host, _config.port)
            .setThreadNum(_config.io_threads);

        http::configure(_config);
        add_handlers();
    }

    void API::start_server() {
        drogon::app().run();
    }

    void API::add_handlers() {
        drogon::app().registerHandler(
            "/",

            [this](const drogon::HttpRequestPtr &req, Callback &&callback) {
                base_handler(req, std::move(callback));
            },
            { drogon::Get }
        );

        drogon::app().registerHandler(
            "/health",

            [this](const drogon::HttpRequestPtr &req, Callback &&callback) {
                health_handler(req, std::move(callback));
            },
            { drogon::Get }
        );

        drogon::app().registerHandler(
            "/ready",

            [this](const drogon::HttpRequestPtr &req, Callback &&callback) {
                ready_handler(req, std::move(callback));
            },
            { drogon::Get }
        );

        drogon::app().registerHandler(
            echo_path,
            [this](const drogon::HttpRequestPtr& req, Callback&& callback) {
                echo_handler(req, std::move(callback));
            },
            { drogon::Post }
        );

        // Drogon answers OPTIONS automatically after routing. Apply our allowlist before that.
        drogon::app().registerPreRoutingAdvice(
            [origin = _config.cors_origin](const drogon::HttpRequestPtr& req,
                                           drogon::AdviceCallback&& respond,
                                           drogon::AdviceChainCallback&& next) {
                if (req->method() == drogon::Options && req->path() == echo_path) {
                    respond(http::preflight(req, origin, "POST"));
                }
                else {
                    next();
                }
            }
        );
    }

    void API::base_handler(const drogon::HttpRequestPtr &req, Callback &&callback) {
        Json::Value json;

        json["status"] = "ok";
        json["message"] = "API is online!";

        auto response = drogon::HttpResponse::newHttpJsonResponse(json);
        callback(response);
    }

    void API::health_handler(const drogon::HttpRequestPtr &req, Callback &&callback) {
        Json::Value json;

        json["status"] = "ok";
        json["message"] = "API is online!";

        auto response = drogon::HttpResponse::newHttpJsonResponse(json);
        response->setStatusCode(drogon::HttpStatusCode::k200OK);

        callback(response);
    }

    void API::ready_handler(const drogon::HttpRequestPtr &req, Callback &&callback) {
        auto handler =
            [callback = std::move(callback)] (database::Status status) {
                const bool ready = (status == database::Status::OK);

                Json::Value json;

                json["status"] =
                    ready ? "ready" : "unavailable";
                json["message"] =
                    ready ? "App is ready." : "Database is unavailable.";

                auto response = drogon::HttpResponse::newHttpJsonResponse(json);
                response->setStatusCode(
                    ready ? drogon::k200OK : drogon::k503ServiceUnavailable
                );

                callback(response);
            };

        _db.check_ready(std::move(handler));
    }

    void API::echo_handler(const drogon::HttpRequestPtr& req, Callback&& callback) {
        const auto& encoding = req->getHeader("content-encoding");
        if (req->contentType() != drogon::CT_APPLICATION_JSON
            || (!encoding.empty() && encoding != "identity")) {
            callback(http::error(req, drogon::k415UnsupportedMediaType, "UNSUPPORTED_MEDIA_TYPE",
                                 "Expected an uncompressed application/json request."));
            return;
        }

        const auto json = http::parse_json(req->body());
        if (!json) {
            callback(http::error(req, drogon::k400BadRequest, "INVALID_JSON", "Invalid JSON body."));
            return;
        }

        EchoRequest input;
        try {
            if (!json->isObject() || json->size() != 2 || !json->isMember("id") || !json->isMember("amount")) {
                throw std::invalid_argument("Expected id and amount");
            }
            input.id = fromJson<std::int64_t>((*json)["id"]);
            input.amount = fromJson<types::Decimal>((*json)["amount"]);
        }
        catch (const std::invalid_argument&) {
            callback(http::error(req, drogon::k400BadRequest, "INVALID_DTO",
                                 "Expected id (BIGINT) and amount (NUMERIC(40,20)) as strings."));
            return;
        }
        catch (const std::overflow_error&) {
            callback(http::error(req, drogon::k400BadRequest, "INVALID_DTO",
                                 "Amount is outside the NUMERIC(40,20) range."));
            return;
        }

        http::dispatch(_db, req, std::move(callback), [input = std::move(input)](database::Transaction& tx) {
            const auto row = tx.exec(
                "SELECT $1::bigint, $2::numeric(40,20), CURRENT_TIMESTAMP",
                pqxx::params{input.id, input.amount}
            ).one_row();

            Json::Value response;
            response["id"] = toJson(row[0].as<std::int64_t>());
            response["amount"] = toJson(row[1].as<types::Decimal>());
            response["checked_at"] = toJson(row[2].as<types::Timestamp>());
            return response;
        });
    }
}
