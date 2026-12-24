#include "identity/password_hasher.hpp"

#include <chrono>
#include <future>
#include <memory>
#include <optional>
#include <string>
#include <string_view>
#include <utility>

#include <catch2/catch_test_macros.hpp>

using namespace exchange::identity;
using namespace std::chrono_literals;

namespace {
    constexpr std::string_view password = "a password used in tests only";

    std::future<PasswordVerifyResult> startVerification(
        PasswordHasher& hasher,
        std::string_view candidate,
        std::optional<std::string> encodedHash
    ) {
        auto result = std::make_shared<std::promise<PasswordVerifyResult>>();
        auto future = result->get_future();
        hasher.verify(Password{candidate}, std::move(encodedHash), [result](auto value) {
            result->set_value(std::move(value));
        });
        return future;
    }

    PasswordVerifyResult verifyPassword(
        PasswordHasher& hasher,
        std::string_view candidate,
        std::optional<std::string> encodedHash
    ) {
        auto future = startVerification(hasher, candidate, std::move(encodedHash));
        REQUIRE(future.wait_for(5s) == std::future_status::ready);
        return future.get();
    }
}

TEST_CASE("Password hasher verifies only the matching password against an Argon2id hash") {
    PasswordHasher hasher;
    auto result = std::make_shared<std::promise<PasswordHashResult>>();
    auto future = result->get_future();
    hasher.hash(Password{password}, [result](auto value) { result->set_value(std::move(value)); });
    REQUIRE(future.wait_for(5s) == std::future_status::ready);
    const auto hash = future.get();
    REQUIRE(hash);
    CHECK(hash->starts_with("$argon2id$"));

    const auto correct = verifyPassword(hasher, password, *hash);
    REQUIRE(correct);
    CHECK(*correct);

    const auto wrong = verifyPassword(hasher, "a different password", *hash);
    REQUIRE(wrong);
    CHECK_FALSE(*wrong);

    const auto malformed = verifyPassword(hasher, password, *hash + '\0' + "suffix");
    REQUIRE(malformed);
    CHECK_FALSE(*malformed);
}

TEST_CASE("Password verification for unknown users shares the bounded hashing queue") {
    PasswordHasher hasher(1);
    std::promise<void> releaseWorker;
    auto gate = releaseWorker.get_future().share();
    auto started = std::make_shared<std::promise<PasswordHashResult>>();
    auto first = started->get_future();
    hasher.hash(Password{password}, [started, gate](auto value) {
        started->set_value(std::move(value));
        gate.wait();
    });
    REQUIRE(first.wait_for(5s) == std::future_status::ready);
    const auto hash = first.get();
    REQUIRE(hash);

    auto unknown = startVerification(hasher, password, std::nullopt);
    auto rejected = startVerification(hasher, password, *hash);
    CHECK(unknown.wait_for(0s) == std::future_status::timeout);
    REQUIRE(rejected.wait_for(0s) == std::future_status::ready);
    const auto rejectedResult = rejected.get();
    REQUIRE_FALSE(rejectedResult);
    CHECK(rejectedResult.error() == PasswordHashError::Overloaded);

    releaseWorker.set_value();
    REQUIRE(unknown.wait_for(5s) == std::future_status::ready);
    const auto unknownResult = unknown.get();
    REQUIRE(unknownResult);
    CHECK_FALSE(*unknownResult);

    const auto retried = verifyPassword(hasher, password, *hash);
    REQUIRE(retried);
    CHECK(*retried);
}
