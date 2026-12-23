#include "api/registration.hpp"
#include "api/http.hpp"
#include "db/database.hpp"
#include "identity/registration_service.hpp"

#include <array>
#include <exception>
#include <future>
#include <string>
#include <thread>
#include <vector>

#include <catch2/catch_test_macros.hpp>
#include <drogon/HttpAppFramework.h>
#include <drogon/HttpClient.h>
#include <sodium.h>
#include <trantor/net/EventLoopThread.h>

using namespace exchange;
using namespace std::chrono_literals;

namespace {
    using Result = database::IdentityRepository::RegistrationResult;

    database::Status execute(database::Database& db, database::Work work) {
        auto result = std::make_shared<std::promise<database::Status>>();
        auto future = result->get_future();
        db.submit(std::move(work), [result](auto status) { result->set_value(status); });
        REQUIRE(future.wait_for(5s) == std::future_status::ready);
        return future.get();
    }

    std::future<Result>
    beginRegistration(identity::RegistrationService& service, identity::RegistrationInput input) {
        auto result = std::make_shared<std::promise<Result>>();
        auto future = result->get_future();
        service.registerUser(std::move(input), [result](Result value) {
            result->set_value(std::move(value));
        });
        return future;
    }

    Result registerUser(identity::RegistrationService& service, identity::RegistrationInput input) {
        auto result = beginRegistration(service, std::move(input));
        REQUIRE(result.wait_for(10s) == std::future_status::ready);
        return result.get();
    }

    void createIdentityTables(database::Database& db) {
        // Временные таблицы изолируют каждый тест в сессии одного воркера.
        REQUIRE(
            execute(db, [](database::Transaction& tx) {
                tx.exec(
                    "CREATE TEMP TABLE users (id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, "
                    "email text NOT NULL CONSTRAINT uq_users_email UNIQUE, name text, pwd_hash text)"
                );
                tx.exec(
                    "CREATE TEMP TABLE roles (id bigint PRIMARY KEY, name text NOT NULL UNIQUE)"
                );
                tx.exec(
                    "CREATE TEMP TABLE user_roles (user_id bigint REFERENCES users, "
                    "role_id bigint REFERENCES roles, PRIMARY KEY (user_id, role_id))"
                );
                tx.exec("INSERT INTO roles VALUES (1, 'TRADER')");
            }) == database::Status::OK
        );
    }
}

TEST_CASE(
    "Registration normalizes email and stores a verified hash and TRADER role",
    "[postgres]"
) {
    const auto config = app::Config::load().database;
    database::Database db(config, 1);
    db.connect();
    createIdentityTables(db);
    database::IdentityRepository repository(db);
    identity::RegistrationService service(repository);

    const std::string password = "sample correct horse battery staple";
    const auto created =
        registerUser(service, {"  Alice@Example.COM\t", " Alice ", identity::Password{password}});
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

    const auto duplicate =
        registerUser(service, {"ALICE@example.com", "Other", identity::Password{password}});
    REQUIRE_FALSE(duplicate);
    CHECK(duplicate.error() == database::Status::Conflict);
    const auto invalid = registerUser(service, {"bad-email", "Other", identity::Password{"short"}});
    REQUIRE_FALSE(invalid);
    CHECK(invalid.error() == database::Status::Constraint);

    REQUIRE(execute(db, [](database::Transaction& tx) {
                tx.exec("DELETE FROM user_roles");
                tx.exec("DELETE FROM roles");
            }) == database::Status::OK);
    const auto missingRole =
        registerUser(service, {"bob@example.com", "Bob", identity::Password{password}});
    REQUIRE_FALSE(missingRole);
    std::int64_t users{};
    REQUIRE(execute(db, [&](database::Transaction& tx) {
                users = tx.exec("SELECT count(*) FROM users").one_row()[0].as<std::int64_t>();
            }) == database::Status::OK);
    CHECK(users == 1);
}

TEST_CASE("Registration holds its capacity while the database transaction waits", "[postgres]") {
    auto config = app::Config::load().database;
    config.timeout = 10s;
    database::Database db(config, 1);
    db.connect();
    createIdentityTables(db);
    database::IdentityRepository repository(db);
    identity::RegistrationService service(repository, 1);

    int pid = 0;
    REQUIRE(
        execute(db, [&](database::Transaction& tx) {
            pid = tx.exec("SELECT pg_backend_pid()").one_row()[0].as<int>();
            tx.exec(
                "CREATE FUNCTION pg_temp.wait_registration() RETURNS trigger LANGUAGE plpgsql AS $$ "
                "BEGIN PERFORM pg_advisory_xact_lock(pg_backend_pid()); RETURN NEW; END $$"
            );
            tx.exec(
                "CREATE TRIGGER wait_registration BEFORE INSERT ON users "
                "FOR EACH ROW EXECUTE FUNCTION pg_temp.wait_registration()"
            );
        }) == database::Status::OK
    );

    database::Database observer(config, 1);
    observer.connect();
    auto locked = std::make_shared<std::promise<void>>();
    auto waiting = std::make_shared<std::promise<bool>>();
    std::promise<void> unlock;
    auto lockedFuture = locked->get_future();
    auto waitingFuture = waiting->get_future();
    auto release = unlock.get_future().share();
    observer.submit(
        [pid, locked, waiting, release](database::Transaction& tx) {
            tx.exec("SELECT pg_advisory_xact_lock($1::bigint)", pqxx::params{pid});
            locked->set_value();
            const auto deadline = std::chrono::steady_clock::now() + 4s;
            while (std::chrono::steady_clock::now() < deadline) {
                const auto blocked =
                    tx.exec(
                          "SELECT EXISTS (SELECT 1 FROM pg_locks "
                          "WHERE pid = $1 AND locktype = 'advisory' AND NOT granted)",
                          pqxx::params{pid}
                    )
                        .one_row()[0]
                        .as<bool>();
                if (blocked) {
                    waiting->set_value(true);
                    release.wait_for(4s);
                    return;
                }
                std::this_thread::sleep_for(10ms);
            }
            waiting->set_value(false);
        },
        [](database::Status) {}
    );

    REQUIRE(lockedFuture.wait_for(4s) == std::future_status::ready);
    constexpr auto validPassword = "sample correct horse battery staple";
    auto first = beginRegistration(
        service,
        {"first@example.com", "First", identity::Password{validPassword}}
    );
    REQUIRE(waitingFuture.wait_for(5s) == std::future_status::ready);
    REQUIRE(waitingFuture.get());
    auto second = beginRegistration(
        service,
        {"second@example.com", "Second", identity::Password{validPassword}}
    );
    const auto rejectedImmediately = second.wait_for(0s);
    unlock.set_value();
    REQUIRE(rejectedImmediately == std::future_status::ready);
    const auto rejection = second.get();
    REQUIRE_FALSE(rejection);
    CHECK(rejection.error() == database::Status::Overloaded);
    REQUIRE(first.wait_for(5s) == std::future_status::ready);
    REQUIRE(first.get());
    REQUIRE(
        registerUser(service, {"second@example.com", "Second", identity::Password{validPassword}})
    );
}

TEST_CASE("Registration validates UTF-8 code points and ASCII mailbox syntax") {
    std::string unicode;
    for (int i = 0; i < 128; ++i) {
        unicode += "\xc3\xa9";
    }
    identity::RegistrationInput input{
        " \"A\\!b\"@XN--E1AFMKFD.example ",
        unicode,
        identity::Password{unicode}
    };
    REQUIRE(identity::normalizeRegistration(input));
    CHECK(input.email == "a!b@xn--e1afmkfd.example");

    input.name += "\xc3\xa9";
    CHECK_FALSE(identity::normalizeRegistration(input));
    input.name = "Valid";
    input.password = identity::Password{std::string("long passphrase") + "\xc0\xaf"};
    CHECK_FALSE(identity::normalizeRegistration(input));
    input.password = identity::Password{unicode};
    input.email = "a..b@example.com";
    CHECK_FALSE(identity::normalizeRegistration(input));
    input.email = "a@example-.com";
    CHECK_FALSE(identity::normalizeRegistration(input));
    input.email = "\"A B\"@example.com";
    REQUIRE(identity::normalizeRegistration(input));
    CHECK(input.email == "\"a b\"@example.com");
}

TEST_CASE("Registration HTTP endpoint validates, registers and throttles requests", "[postgres]") {
    const auto config = app::Config::load().database;
    database::Database db(config, 1);
    db.connect();
    createIdentityTables(db);
    database::IdentityRepository repository(db);
    identity::RegistrationService service(repository);
    server::http::configure({});
    server::registerIdentityRoute(service);

    std::jthread worker;
    std::exception_ptr error;
    std::vector<std::pair<drogon::ReqResult, drogon::HttpResponsePtr>> replies;
    auto& app = drogon::app();
    app.addListener("127.0.0.1", 0).setThreadNum(1).registerBeginningAdvice([&] {
        const auto port = app.getListeners().at(0).toPort();
        app.getLoop()->queueInLoop([&, port] {
            worker = std::jthread([&, port] {
                try {
                    trantor::EventLoopThread clientLoop;
                    clientLoop.run();
                    const auto client = drogon::HttpClient::newHttpClient(
                        "http://127.0.0.1:" + std::to_string(port),
                        clientLoop.getLoop()
                    );
                    const auto send = [&](std::string body, bool json = true) {
                        auto request = drogon::HttpRequest::newHttpRequest();
                        request->setMethod(drogon::Post);
                        request->setPath("/api/v1/auth/register");
                        request->setContentTypeCode(
                            json ? drogon::CT_APPLICATION_JSON : drogon::CT_TEXT_PLAIN
                        );
                        request->addHeader(
                            "x-forwarded-for",
                            "192.0.2." + std::to_string(replies.size() + 1)
                        );
                        request->setBody(std::move(body));
                        replies.push_back(client->sendRequest(request, 5));
                    };

                    send(
                        R"({"email":"  A!b@Example.COM  ","name":"Name","password":"sample correct horse battery staple"})"
                    );
                    send(
                        R"({"email":"\"a!b\"@example.com","name":"Name","password":"sample correct horse battery staple"})"
                    );
                    send(
                        R"({"email":"valid@example.com","name":"Name","password":"\u00e9\u00e9\u00e9\u00e9\u00e9\u00e9\u00e9\u00e9"})"
                    );
                    send("{}", false);
                    send("{");
                    send("{}");
                }
                catch (...) {
                    error = std::current_exception();
                }
                app.quit();
            });
        });
    });
    app.run();
    worker.join();
    if (error) {
        std::rethrow_exception(error);
    }

    const std::array expected{201, 409, 422, 415, 400, 429};
    REQUIRE(replies.size() == expected.size());
    for (std::size_t i = 0; i < replies.size(); ++i) {
        const auto& [result, response] = replies[i];
        REQUIRE(result == drogon::ReqResult::Ok);
        REQUIRE(response);
        CHECK(static_cast<int>(response->statusCode()) == expected[i]);
        REQUIRE(response->getJsonObject());
        const auto& json = *response->getJsonObject();
        if (i == 0) {
            CHECK(json.size() == 1);
            CHECK(json["id"].isString());
        }
        else {
            CHECK(json.size() == 3);
            CHECK(json["correlation_id"].asString() == response->getHeader("x-correlation-id"));
            CHECK_FALSE(response->body().contains("sample correct"));
        }
    }
    CHECK_FALSE(replies.back().second->getHeader("retry-after").empty());
}
