#include "api.hpp"

#include "api/dto/echo.hpp"
#include "db/demo_repository.hpp"

#include <drogon/HttpAppFramework.h>

namespace exchange::server {
    namespace {
        constexpr auto echo_path = "/api/v1/demo/echo";
    }

    API::API(const app::ServerConfig& config, database::DemoRepository& demo, CheckReady check_ready)
        : _config(config), _demo(demo), _check_ready(std::move(check_ready)) {}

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

        http::register_route(
            echo_path,
            drogon::Post,
            [this](const drogon::HttpRequestPtr& req, Callback&& callback) {
                echo_handler(req, std::move(callback));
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

        _check_ready(std::move(handler));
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

        auto input = dto::parse_echo_request(*json);
        if (!input) {
            callback(http::error(req, drogon::k400BadRequest, "INVALID_DTO", input.error()));
            return;
        }

        http::dispatch(
            req,
            std::move(callback),
            [this, input = std::move(*input)](database::DemoRepository::EchoCompletion done) mutable {
                _demo.echo(input.id, std::move(input.amount), std::move(done));
            },
            [](const database::EchoResult& result) {
                return http::json_response(
                    dto::echo_response(result.id, result.amount, result.checked_at),
                    drogon::k200OK
                );
            }
        );
    }
}
