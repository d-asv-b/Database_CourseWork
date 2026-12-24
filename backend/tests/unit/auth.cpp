#include "identity/auth.hpp"
#include "domain/id.hpp"
#include "identity/token.hpp"

#include <array>
#include <cstdint>
#include <string>
#include <string_view>
#include <type_traits>
#include <utility>

#include <catch2/catch_test_macros.hpp>

using namespace exchange::identity;
using exchange::types::SessionId;
using exchange::types::UserId;

TEST_CASE("Session tokens have a canonical unpadded base64url representation") {
    const auto token = Token::generate();
    CHECK(token.view().size() == 43);
    CHECK(Token::valid(token.view()));

    const std::string canonical(43, 'A');
    CHECK(Token::valid(canonical));
    CHECK_FALSE(Token::valid(std::string_view(canonical).substr(1)));
    CHECK_FALSE(Token::valid(canonical + "="));
    CHECK_FALSE(Token::valid(std::string(43, 'B')));
    for (const char invalid : std::array{'+', '/', '=', ' ', '\n', '\0'}) {
        auto value = canonical;
        value.front() = invalid;
        CHECK_FALSE(Token::valid(value));
    }

    auto urlSafe = canonical;
    urlSafe[0] = '-';
    urlSafe[1] = '_';
    CHECK(Token::valid(urlSafe));
}

TEST_CASE("Session token hashing returns the BLAKE2b-256 digest as lowercase hex") {
    const std::string token(43, 'A');
    CHECK(Token::hash(token) == "6342b384e5d6294c5df1110132b93b97b395a2ff4cca498af637b3e06b3095dd");
}

TEST_CASE("Moving a session token transfers its value and leaves an empty source") {
    static_assert(!std::is_copy_constructible_v<Token>);
    static_assert(!std::is_copy_assignable_v<Token>);
    static_assert(std::is_nothrow_move_constructible_v<Token>);
    static_assert(std::is_nothrow_move_assignable_v<Token>);

    auto source = Token::generate();
    const auto hash = Token::hash(source.view());
    Token moved(std::move(source));
    CHECK(source.view().empty());
    CHECK(Token::hash(moved.view()) == hash);

    auto destination = Token::generate();
    destination = std::move(moved);
    CHECK(moved.view().empty());
    CHECK(Token::hash(destination.view()) == hash);
}

TEST_CASE("Authorization checks permission bits, role names, and resource ownership") {
    const AuthContext auth{
        UserId{42},
        SessionId{3},
        "owner@example.com",
        "Owner",
        {"TRADER", "MARKET_ADMIN"},
        static_cast<std::uint32_t>(Permission::ManageMarkets) |
            static_cast<std::uint32_t>(Permission::ReadAnyAccount),
    };
    CHECK(auth.hasPermission(Permission::ManageMarkets));
    CHECK(auth.hasPermission(Permission::ReadAnyAccount));
    CHECK_FALSE(auth.hasPermission(Permission::ManageAssets));
    CHECK_FALSE(auth.hasPermission(Permission::ManageSimulation));
    CHECK(auth.hasRole("TRADER"));
    CHECK(auth.hasRole("MARKET_ADMIN"));
    CHECK_FALSE(auth.hasRole("trader"));
    CHECK_FALSE(auth.hasRole("ADMIN"));
    CHECK(auth.isOwner(UserId{42}));
    CHECK_FALSE(auth.isOwner(UserId{41}));
}
