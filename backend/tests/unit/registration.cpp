#include "identity/registration_input.hpp"

#include <string>

#include <catch2/catch_test_macros.hpp>

using namespace exchange::identity;

namespace {
    RegistrationInput validInput() {
        return {"alice@example.com", "Alice", Password{"sample correct horse"}};
    }
}

TEST_CASE("Registration normalizes email and name but preserves the password") {
    RegistrationInput input{
        "  ALICE+Tag@Example.COM\t",
        "  Alice Smith\r\n",
        Password{"  pass word   1"}
    };
    REQUIRE(normalizeRegistration(input));
    CHECK(input.email == "alice+tag@example.com");
    CHECK(input.name == "Alice Smith");
    CHECK(input.password.view() == "  pass word   1");
}

TEST_CASE("Registration enforces email syntax and byte limits after trimming") {
    auto input = validInput();
    for (const auto* email :
         {"", "  ", "bad-email", "@a.io", "a@@b.io", "a..b@c.io", "a@-b.io", "a@b"}) {
        CAPTURE(email);
        input.email = email;
        CHECK_FALSE(normalizeRegistration(input));
    }

    input.email = std::string(64, 'a') + "@example.com";
    CHECK(normalizeRegistration(input));
    input.email.insert(0, "a");
    CHECK_FALSE(normalizeRegistration(input));

    const std::string label(63, 'b');
    const auto address = std::string(60, 'a') + "@" + label + "." + label + "." + label + ".c";
    REQUIRE(address.size() == 254);
    input.email = " " + address + " ";
    CHECK(normalizeRegistration(input));
    input.email = address + "c";
    CHECK_FALSE(normalizeRegistration(input));
}

TEST_CASE(
    "Registration accepts names from 1 to 128 Unicode code points without control characters"
) {
    auto input = validInput();
    for (const auto* name : {"", " \t ", "A\nB", "A\x7f"}) {
        CAPTURE(name);
        input.name = name;
        CHECK_FALSE(normalizeRegistration(input));
    }
    input.name = " A ";
    CHECK(normalizeRegistration(input));
    input.name = " " + std::string(127, 'a') + "Я ";
    CHECK(normalizeRegistration(input));
    input.name += 'a';
    CHECK_FALSE(normalizeRegistration(input));
}

TEST_CASE("Registration accepts passwords from 15 to 128 Unicode code points") {
    auto input = validInput();
    for (int size : {0, 14, 15, 128, 129}) {
        CAPTURE(size);
        input.password = Password{std::string(size, 'p')};
        CHECK(normalizeRegistration(input) == (size >= 15 && size <= 128));
    }
}

TEST_CASE("Registration validates UTF-8 code points and ASCII mailbox syntax") {
    std::string unicode;
    for (int i = 0; i < 128; ++i) {
        unicode += "\xc3\xa9";
    }
    RegistrationInput input{" \"A\\!b\"@XN--E1AFMKFD.example ", unicode, Password{unicode}};
    REQUIRE(normalizeRegistration(input));
    CHECK(input.email == "a!b@xn--e1afmkfd.example");

    input.name += "\xc3\xa9";
    CHECK_FALSE(normalizeRegistration(input));
    input.name = "Valid";
    input.password = Password{unicode + "a"};
    CHECK_FALSE(normalizeRegistration(input));
    input.password = Password{std::string("long passphrase") + "\xc0\xaf"};
    CHECK_FALSE(normalizeRegistration(input));
    input.password = Password{unicode};
    input.email = "a..b@example.com";
    CHECK_FALSE(normalizeRegistration(input));
    input.email = "a@example-.com";
    CHECK_FALSE(normalizeRegistration(input));
    input.email = "\"A B\"@example.com";
    REQUIRE(normalizeRegistration(input));
    CHECK(input.email == "\"a b\"@example.com");
}
