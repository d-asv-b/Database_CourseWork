#include "app/config.hpp"
#include "db/database.hpp"
#include "db/identity_repository.hpp"
#include "db/session_repository.hpp"
#include "db/status.hpp"
#include "identity/authentication_service.hpp"
#include "identity/login_rate_limiter.hpp"
#include "identity/password.hpp"
#include "identity/password_hasher.hpp"
#include "identity/session_service.hpp"

#include <chrono>
#include <future>
#include <memory>
#include <stdexcept>
#include <string>
#include <utility>
#include <variant>

#include <catch2/catch_test_macros.hpp>

using namespace exchange;
using namespace exchange::identity;
using namespace std::chrono_literals;

namespace {
    AuthFailure loginFailure(AuthenticationService& service, LoginInput input, std::string ip) {
        auto result = std::make_shared<std::promise<AuthResult<SessionTokens>>>();
        auto future = result->get_future();
        service.login(std::move(input), {std::move(ip), "Catch2"}, [result](auto value) {
            result->set_value(std::move(value));
        });
        REQUIRE(future.wait_for(5s) == std::future_status::ready);
        auto value = future.get();
        REQUIRE_FALSE(value);
        return std::move(value.error());
    }
}

TEST_CASE("Login limiter counts by IP and email and resets when its window expires") {
    app::AuthConfig config;
    config.login_window = 10s;
    config.login_email_limit = 1;
    config.login_ip_limit = 2;
    LoginRateLimiter limiter(config);
    const auto start = std::chrono::steady_clock::time_point{1s};

    CHECK(limiter.retryAfter("127.0.0.1", "first@example.com", start) == 0s);
    CHECK(limiter.retryAfter("127.0.0.2", "first@example.com", start + 250ms) == 10s);
    CHECK(limiter.retryAfter("127.0.0.1", "second@example.com", start + 2s) == 0s);
    CHECK(limiter.retryAfter("127.0.0.1", "third@example.com", start + 2500ms) == 8s);
    CHECK(limiter.retryAfter("127.0.0.3", "third@example.com", start + 9500ms) == 0s);
    CHECK(limiter.retryAfter("127.0.0.1", "first@example.com", start + 9999ms) == 1s);
    CHECK(limiter.retryAfter("127.0.0.1", "first@example.com", start + 10s) == 0s);
}

TEST_CASE("Login validates input before lookup and counts equivalent email addresses together") {
    app::AuthConfig config;
    config.login_email_limit = 1;
    database::Database db(app::DatabaseConfig{}, 1);
    database::SessionRepository repository(db);
    SessionService sessions(repository, config.access_ttl, config.refresh_ttl);
    PasswordHasher hasher(1);
    database::IdentityRepository users(db);
    AuthenticationService service(users, sessions, hasher, config);
    constexpr auto password = "a password used in tests only";

    auto reject = [&](LoginInput input) {
        const auto failure = loginFailure(service, std::move(input), "127.0.0.1");
        CHECK(std::get<AuthError>(failure) == AuthError::InvalidCredentials);
    };
    reject({"invalid", Password{password}});
    reject({"trader@example.com", Password{""}});
    reject({"trader@example.com", Password{std::string(513, 'a')}});

    const auto first =
        loginFailure(service, {" \"TRADER\"@Example.com ", Password{password}}, "127.0.0.1");
    CHECK(std::get<database::Status>(first) == database::Status::Unavailable);
    const auto second =
        loginFailure(service, {"trader@example.com", Password{password}}, "127.0.0.2");
    CHECK(std::get<RateLimited>(second).retryAfter > 0s);
}

TEST_CASE("Authentication requires a trusted origin and representable cookie lifetime") {
    app::Config config;
    CHECK_THROWS_AS(config.validate(), std::runtime_error);
    config.server.cors_origin = "http://localhost:5173";
    CHECK_NOTHROW(config.validate());
    config.auth.refresh_ttl = config.auth.access_ttl;
    CHECK_THROWS_AS(config.validate(), std::runtime_error);
    config.auth.refresh_ttl = std::chrono::seconds::max();
    CHECK_THROWS_AS(config.validate(), std::runtime_error);
}
