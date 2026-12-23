#include "db/database.hpp"
#include "identity/registration_service.hpp"

#include <future>
#include <string>

#include <catch2/catch_test_macros.hpp>
#include <sodium.h>

using namespace exchange;
using namespace std::chrono_literals;

namespace {
    using Result = identity::RegistrationResult;

    database::Status execute(database::Database& db, database::Work work) {
        auto result = std::make_shared<std::promise<database::Status>>();
        auto future = result->get_future();
        db.submit(std::move(work), [result](auto status) { result->set_value(status); });
        REQUIRE(future.wait_for(5s) == std::future_status::ready);
        return future.get();
    }

    Result registerUser(identity::RegistrationService& service, identity::RegistrationInput input) {
        auto result = std::make_shared<std::promise<Result>>();
        auto future = result->get_future();
        service.registerUser(std::move(input), [result](Result value) {
            result->set_value(std::move(value));
        });
        REQUIRE(future.wait_for(10s) == std::future_status::ready);
        return future.get();
    }
}

TEST_CASE(
    "Registration normalizes email and stores a verified hash and TRADER role",
    "[postgres]"
) {
    const auto config = app::Config::load().database;
    database::Database db(config, 1);
    db.connect();
    database::IdentityRepository repository(db);
    identity::RegistrationService service(repository);

    // Временные таблицы изолируют тест и имитируют ограничения миграции F05.
    REQUIRE(
        execute(db, [](database::Transaction& tx) {
            tx.exec(
                "CREATE TEMP TABLE users (id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, "
                "email text NOT NULL CONSTRAINT uq_users_email UNIQUE, name text, pwd_hash text)"
            );
            tx.exec("CREATE TEMP TABLE roles (id bigint PRIMARY KEY, name text NOT NULL UNIQUE)");
            tx.exec(
                "CREATE TEMP TABLE user_roles (user_id bigint REFERENCES users, "
                "role_id bigint REFERENCES roles, PRIMARY KEY (user_id, role_id))"
            );
            tx.exec("INSERT INTO roles VALUES (1, 'TRADER')");
        }) == database::Status::OK
    );

    const std::string password = "sample correct horse battery staple";
    const auto created = registerUser(service, {"  Alice@Example.COM\t", " Alice ", password});
    REQUIRE(created);

    std::string hash;
    std::string name;
    std::string role;
    REQUIRE(
        execute(db, [&](database::Transaction& tx) {
            const auto row =
                tx.exec(
                      "SELECT u.name, u.pwd_hash, r.name FROM users u "
                      "JOIN user_roles ur ON ur.user_id = u.id JOIN roles r ON r.id = ur.role_id "
                      "WHERE u.email = 'alice@example.com' AND u.id = $1",
                      pqxx::params{created->value()}
                )
                    .one_row();
            name = row[0].as<std::string>();
            hash = row[1].as<std::string>();
            role = row[2].as<std::string>();
        }) == database::Status::OK
    );
    CHECK(name == "Alice");
    CHECK(role == "TRADER");
    CHECK(hash.starts_with("$argon2id$"));
    CHECK(crypto_pwhash_str_verify(hash.c_str(), password.data(), password.size()) == 0);

    const auto duplicate = registerUser(service, {"ALICE@example.com", "Other", password});
    REQUIRE_FALSE(duplicate);
    CHECK(duplicate.error() == identity::RegistrationFailure{database::Status::Conflict});
    const auto invalid = registerUser(service, {"bad-email", "Other", "short"});
    REQUIRE_FALSE(invalid);
    CHECK(invalid.error() == identity::RegistrationFailure{identity::RegistrationError::InvalidInput});

    REQUIRE(execute(db, [](database::Transaction& tx) {
                tx.exec("DELETE FROM user_roles");
                tx.exec("DELETE FROM roles");
            }) == database::Status::OK);
    const auto missingRole = registerUser(service, {"bob@example.com", "Bob", password});
    REQUIRE_FALSE(missingRole);
    std::int64_t users{};
    REQUIRE(execute(db, [&](database::Transaction& tx) {
                users = tx.exec("SELECT count(*) FROM users").one_row()[0].as<std::int64_t>();
            }) == database::Status::OK);
    CHECK(users == 1);
}
