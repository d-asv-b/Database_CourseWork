#include "api/http.hpp"
#include "app/metrics.hpp"

#include "api/dto/echo.hpp"
#include "api/dto/registration.hpp"
#include "api/registration.hpp"
#include <chrono>

#include <catch2/catch_test_macros.hpp>

#include <expected>
#include <string_view>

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

TEST_CASE("JSON requests return a DTO without sending a response on success") {
    auto request = drogon::HttpRequest::newHttpRequest();
    request->setContentTypeCode(drogon::CT_APPLICATION_JSON);
    request->addHeader("content-encoding", "identity");
    const http::Callback callback = [](const auto&) {
        FAIL("Unexpected response");
    };

    request->setBody(R"({"email":"a@example.com","name":"Alice","password":"example password"})");
    const auto user = http::parse_request(request, callback, dto::parseRegistration);
    REQUIRE(user);
    CHECK(user->email == "a@example.com");
    CHECK(user->name == "Alice");
    CHECK(user->password.view() == "example password");

    request->setBody(R"({"id":"7","amount":"0.01"})");
    const auto echo = http::parse_request(request, callback, dto::parse_echo_request);
    REQUIRE(echo);
    CHECK(echo->id == 7);
}

TEST_CASE("Invalid JSON requests send exactly one error and return no DTO") {
    auto request = drogon::HttpRequest::newHttpRequest();
    request->setContentTypeCode(drogon::CT_APPLICATION_JSON);
    request->setBody("{}");
    auto status = drogon::k400BadRequest;
    std::string_view code = "INVALID_DTO";

    SECTION("Unsupported content type") {
        request->setContentTypeCode(drogon::CT_TEXT_PLAIN);
        status = drogon::k415UnsupportedMediaType;
        code = "UNSUPPORTED_MEDIA_TYPE";
    }
    SECTION("Unsupported encoding") {
        request->addHeader("content-encoding", "gzip");
        status = drogon::k415UnsupportedMediaType;
        code = "UNSUPPORTED_MEDIA_TYPE";
    }
    SECTION("Malformed JSON") {
        request->setBody("{");
        code = "INVALID_JSON";
    }
    SECTION("Invalid registration fields") {
        request->setBody(R"({"email":"a@example.com","name":"Alice","password":42})");
    }

    int calls = 0;
    const auto input = http::parse_request(
        request,
        [&](const auto& response) {
            ++calls;
            CHECK(response->statusCode() == status);
            const auto body = response->getJsonObject();
            REQUIRE(body);
            CHECK((*body)["code"].asString() == code);
            if (code == "INVALID_DTO") {
                CHECK(
                    (*body)["message"].asString() == "Expected email, name and password as strings."
                );
            }
        },
        dto::parseRegistration
    );
    CHECK_FALSE(input);
    CHECK(calls == 1);
}

TEST_CASE("Registration distinguishes service failures from database failures") {
    using namespace exchange::identity;
    const auto check =
        [](RegistrationFailure failure, drogon::HttpStatusCode status, std::string_view code) {
            drogon::HttpResponsePtr response;
            http::dispatch(
                drogon::HttpRequest::newHttpRequest(),
                [&](const auto& sent) { response = sent; },
                [failure](auto done) { done(RegistrationResult{std::unexpected(failure)}); },
                [](auto) { return drogon::HttpResponse::newHttpResponse(); },
                registrationError
            );

            REQUIRE(response);
            CHECK(response->statusCode() == status);
            const auto body = response->getJsonObject();
            REQUIRE(body);
            CHECK((*body)["code"].asString() == code);
            CHECK_FALSE((*body)["correlation_id"].asString().empty());
        };

    check(RegistrationError::InvalidInput, drogon::k422UnprocessableEntity, "INVALID_REGISTRATION");
    check(RegistrationError::Overloaded, drogon::k503ServiceUnavailable, "REGISTRATION_OVERLOADED");
    check(RegistrationError::HashingFailed, drogon::k500InternalServerError, "INTERNAL_ERROR");
    check(Status::Overloaded, drogon::k503ServiceUnavailable, "DB_OVERLOADED");
    check(Status::Constraint, drogon::k422UnprocessableEntity, "CONSTRAINT_VIOLATION");
    check(Status::Conflict, drogon::k409Conflict, "CONFLICT");
}

TEST_CASE("Metrics use nearest ranks and distinguish rejection from failure") {
    using namespace exchange::metrics;
    using namespace std::chrono_literals;
    for (int i = 1; i <= 100; ++i) {
        observe(Stage::Matching, i * 1ms);
    }
    observe(Stage::Cancellation, 2ms, Outcome::Rejected);
    observe(Stage::Cancellation, 3ms, Outcome::Error);
    const auto data = snapshot();
    CHECK(data["matching"]["p50_ms"].asDouble() == 50);
    CHECK(data["matching"]["p95_ms"].asDouble() == 95);
    CHECK(data["matching"]["p99_ms"].asDouble() == 99);
    CHECK(data["cancellation"]["total"]["rejected"].asUInt64() == 1);
    CHECK(data["cancellation"]["error_rate"].asDouble() == 0.5);
    CHECK(data["cancellation"]["per_second"]["error"].asDouble() > 0);
}
