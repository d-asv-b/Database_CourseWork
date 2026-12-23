#include "identity/registration_service.hpp"
#include "identity/registration_validation.hpp"

#include <string>

#include <catch2/catch_test_macros.hpp>

using namespace exchange::identity;

namespace {
    RegistrationInput validInput() {
        return {"alice@example.com", "Alice", "sample correct horse"};
    }
}

TEST_CASE("Registration normalizes email and name but preserves the password") {
    RegistrationInput input{"  ALICE+Tag@Example.COM\t", "  Alice Smith\r\n", "  pass word   1"};
    REQUIRE(detail::normalizeAndValidate(input));
    CHECK(input.email == "alice+tag@example.com");
    CHECK(input.name == "Alice Smith");
    CHECK(input.password == "  pass word   1");
}

TEST_CASE("Registration enforces email syntax and byte limits after trimming") {
    auto input = validInput();
    for (const auto* email :
         {"", "  ", "bad-email", "@a.io", "a@@b.io", "a..b@c.io", "a@-b.io", "a@b"}) {
        CAPTURE(email);
        input.email = email;
        CHECK_FALSE(detail::normalizeAndValidate(input));
    }

    input.email = std::string(64, 'a') + "@example.com";
    CHECK(detail::normalizeAndValidate(input));
    input.email.insert(0, "a");
    CHECK_FALSE(detail::normalizeAndValidate(input));

    const std::string label(63, 'b');
    const auto address = std::string(62, 'a') + "@" + label + "." + label + "." + label + ".c";
    REQUIRE(address.size() == 256);
    input.email = " " + address + " ";
    CHECK(detail::normalizeAndValidate(input));
    input.email = address + "c";
    CHECK_FALSE(detail::normalizeAndValidate(input));
}

TEST_CASE("Registration accepts names from 1 to 128 bytes without control characters") {
    auto input = validInput();
    for (const auto* name : {"", " \t ", "A\nB", "A\x7f"}) {
        CAPTURE(name);
        input.name = name;
        CHECK_FALSE(detail::normalizeAndValidate(input));
    }
    input.name = " A ";
    CHECK(detail::normalizeAndValidate(input));
    input.name = " " + std::string(126, 'a') + "Я ";
    CHECK(detail::normalizeAndValidate(input));
    input.name += 'a';
    CHECK_FALSE(detail::normalizeAndValidate(input));
}

TEST_CASE("Registration accepts passwords from 15 to 128 bytes") {
    auto input = validInput();
    for (int size : {0, 14, 15, 128, 129}) {
        CAPTURE(size);
        input.password = std::string(size, 'p');
        CHECK(detail::normalizeAndValidate(input) == (size >= 15 && size <= 128));
    }
}
