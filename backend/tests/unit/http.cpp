#include "api/dto/echo.hpp"
#include "api/http.hpp"

#include <catch2/catch_test_macros.hpp>

#include <expected>

using namespace exchange::server;
using exchange::database::Status;

TEST_CASE("HTTP dispatch uses the success response chosen by the route") {
    auto request = drogon::HttpRequest::newHttpRequest();
    drogon::HttpResponsePtr response;

    http::dispatch(
        request,
        [&](const auto& sent) { response = sent; },
        [](auto done) { done(std::expected<int, Status>{42}); },
        [](int value) {
            Json::Value body;
            body["value"] = value;
            return http::json_response(body, drogon::k201Created);
        }
    );

    REQUIRE(response);
    CHECK(response->statusCode() == drogon::k201Created);
    REQUIRE(response->getJsonObject());
    CHECK((*response->getJsonObject())["value"].asInt() == 42);
}

TEST_CASE("HTTP dispatch skips the success renderer when the operation fails") {
    auto request = drogon::HttpRequest::newHttpRequest();
    drogon::HttpResponsePtr response;
    bool rendered = false;

    http::dispatch(
        request,
        [&](const auto& sent) { response = sent; },
        [](auto done) { done(std::expected<int, Status>{std::unexpected(Status::Timeout)}); },
        [&](int) {
            rendered = true;
            return drogon::HttpResponse::newHttpResponse();
        }
    );

    CHECK_FALSE(rendered);
    REQUIRE(response);
    CHECK(response->statusCode() == drogon::k504GatewayTimeout);
    REQUIRE(response->getJsonObject());
    CHECK((*response->getJsonObject())["code"].asString() == "DB_TIMEOUT");
}

TEST_CASE("Echo DTO validates fields and preserves exact values") {
    Json::Value json;
    json["id"] = "9223372036854775807";
    json["amount"] = "0.00000000000000000001";

    const auto parsed = dto::parse_echo_request(json);
    REQUIRE(parsed);
    const auto response = dto::echo_response(parsed->id, parsed->amount, {});
    CHECK(response["id"] == json["id"]);
    CHECK(response["amount"] == json["amount"]);
    CHECK(response["checked_at"].asString().ends_with("Z"));

    json["id"] = Json::Int64(7);
    CHECK_FALSE(dto::parse_echo_request(json));
    json["id"] = "7";
    json["amount"] = "0.000000000000000000001";
    CHECK_FALSE(dto::parse_echo_request(json));
    json["amount"] = "0.01";
    json["unknown"] = true;
    CHECK_FALSE(dto::parse_echo_request(json));
}
