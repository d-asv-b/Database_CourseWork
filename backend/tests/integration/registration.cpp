#include "api/registration.hpp"
#include "api/http.hpp"
#include "db/database.hpp"
#include "identity/registration_service.hpp"
#include "test_database.hpp"

#include <array>
#include <chrono>
#include <exception>
#include <fstream>
#include <future>
#include <iterator>
#include <memory>
#include <string>
#include <thread>
#include <unordered_map>
#include <utility>
#include <vector>

#include <catch2/catch_test_macros.hpp>
#include <drogon/HttpAppFramework.h>
#include <drogon/HttpClient.h>
#include <pqxx/pqxx>
#include <sodium.h>
#include <trantor/net/EventLoopThread.h>

using namespace exchange;
using namespace std::chrono_literals;

namespace {
    using Result = identity::RegistrationResult;

    std::future<Result>
    startRegistration(identity::RegistrationService& service, identity::RegistrationInput input) {
        auto result = std::make_shared<std::promise<Result>>();
        auto future = result->get_future();
        service.registerUser(std::move(input), [result](Result value) {
            result->set_value(std::move(value));
        });
        return future;
    }

    Result registerUser(identity::RegistrationService& service, identity::RegistrationInput input) {
        auto future = startRegistration(service, std::move(input));
        REQUIRE(future.wait_for(10s) == std::future_status::ready);
        return future.get();
    }

    void waitForInserts(pqxx::work& gate, int count) {
        const auto deadline = std::chrono::steady_clock::now() + 5s;
        while (
            gate.exec(
                    "SELECT count(*) FROM pg_locks WHERE relation = 'users'::regclass "
                    "AND database = (SELECT oid FROM pg_database WHERE datname = current_database()) "
                    "AND mode = 'RowExclusiveLock' AND NOT granted"
            )
                .one_row()[0]
                .as<int>() < count) {
            REQUIRE(std::chrono::steady_clock::now() < deadline);
            std::this_thread::sleep_for(10ms);
        }
    }

    // Временные таблицы видны только одному соединению. Для двух сессий нужна общая схема.
    struct RegistrationSchema {
            pqxx::connection admin;
            std::string name;

            explicit RegistrationSchema(const app::DatabaseConfig& config)
                : admin(
                      std::unordered_map<std::string, std::string>{
                          {"host", config.host},
                          {"port", std::to_string(config.port)},
                          {"dbname", config.name},
                          {"user", config.user},
                          {"password", config.password}
                      }
                  ) {
                pqxx::work tx(admin);
                name = "registration_test_" +
                       tx.exec("SELECT pg_backend_pid()").one_row()[0].as<std::string>();
                tx.exec("CREATE SCHEMA " + name);
                tx.exec("SET search_path TO " + name);
                for (const auto* file : {"0002_identity.sql", "0004_trader_role.sql"}) {
                    std::ifstream stream(std::string(MIGRATIONS_DIR) + "/" + file);
                    REQUIRE(stream.is_open());
                    const std::string sql(std::istreambuf_iterator<char>{stream}, {});
                    tx.exec(sql);
                }
                tx.commit();
            }

            ~RegistrationSchema() {
                try {
                    pqxx::work tx(admin);
                    tx.exec("DROP SCHEMA " + name + " CASCADE");
                    tx.commit();
                }
                catch (const std::exception& e) {
                    WARN("Failed to remove " << name << ": " << e.what());
                }
            }

            void connect(database::Database& db) {
                db.connect();
                auto ready = std::make_shared<std::promise<database::Status>>();
                auto result = ready->get_future();
                db.submit(
                    [schema = name](database::Transaction& tx) {
                        tx.exec("SET search_path TO " + schema);
                    },
                    [ready](auto status) { ready->set_value(status); }
                );
                REQUIRE(result.wait_for(5s) == std::future_status::ready);
                REQUIRE(result.get() == database::Status::OK);
            }
    };
}

TEST_CASE(
    "Registration normalizes email and stores a verified hash and TRADER role",
    "[integration][postgres]"
) {
    exchange::tests::requireTestDatabase();
    const auto config = app::Config::load().database;
    RegistrationSchema schema(config);
    database::Database db(config, 1);
    schema.connect(db);
    database::IdentityRepository repository(db);
    identity::RegistrationService service(repository);

    const std::string password = "sample correct horse battery staple";
    const auto created =
        registerUser(service, {"  Alice@Example.COM\t", " Alice ", identity::Password{password}});
    REQUIRE(created);

    pqxx::nontransaction admin(schema.admin);
    const auto row =
        admin
            .exec(
                "SELECT u.name, u.pwd_hash, r.name FROM users u "
                "JOIN user_roles ur ON ur.user_id = u.id JOIN roles r ON r.id = ur.role_id "
                "WHERE u.email = 'alice@example.com' AND u.id = $1",
                pqxx::params{created->value()}
            )
            .one_row();
    CHECK(row[0].as<std::string>() == "Alice");
    CHECK(row[2].as<std::string>() == "TRADER");
    const auto hash = row[1].as<std::string>();
    CHECK(hash.starts_with("$argon2id$"));
    CHECK(crypto_pwhash_str_verify(hash.c_str(), password.data(), password.size()) == 0);

    const auto duplicate =
        registerUser(service, {"ALICE@example.com", "Other", identity::Password{password}});
    REQUIRE_FALSE(duplicate);
    CHECK(duplicate.error() == identity::RegistrationFailure{database::Status::Conflict});
    const auto invalid =
        registerUser(service, {"bad-email", "Other", identity::Password{password}});
    REQUIRE_FALSE(invalid);
    CHECK(
        invalid.error() == identity::RegistrationFailure{identity::RegistrationError::InvalidInput}
    );

    admin.exec("DELETE FROM user_roles");
    admin.exec("DELETE FROM roles");
    const auto missingRole =
        registerUser(service, {"bob@example.com", "Bob", identity::Password{password}});
    REQUIRE_FALSE(missingRole);
    CHECK(admin.exec("SELECT count(*) FROM users").one_row()[0].as<int>() == 1);
}

TEST_CASE(
    "Concurrent registrations of the same email create one trader",
    "[integration][postgres]"
) {
    exchange::tests::requireTestDatabase();
    auto config = app::Config::load().database;
    config.timeout = 10s;
    RegistrationSchema schema(config);
    database::Database firstDb(config, 1);
    database::Database secondDb(config, 1);
    schema.connect(firstDb);
    schema.connect(secondDb);
    database::IdentityRepository firstRepo(firstDb);
    database::IdentityRepository secondRepo(secondDb);
    identity::RegistrationService firstService(firstRepo);
    identity::RegistrationService secondService(secondRepo);

    // Удерживаем обе вставки до тех пор, пока PostgreSQL не увидит оба запроса.
    pqxx::work gate(schema.admin);
    gate.exec("LOCK TABLE users IN SHARE MODE");
    auto first = startRegistration(
        firstService,
        {" Alice@Example.COM ", "Alice", identity::Password{"first password!"}}
    );
    auto second = startRegistration(
        secondService,
        {"alice@example.com", "Bob", identity::Password{"second password!"}}
    );
    waitForInserts(gate, 2);
    gate.commit();

    REQUIRE(first.wait_for(5s) == std::future_status::ready);
    REQUIRE(second.wait_for(5s) == std::future_status::ready);
    const auto a = first.get();
    const auto b = second.get();
    REQUIRE(a.has_value() != b.has_value());
    const auto& winner = a ? a : b;
    const auto& loser = a ? b : a;
    CHECK(loser.error() == identity::RegistrationFailure{database::Status::Conflict});

    pqxx::read_transaction verify(schema.admin);
    const auto row =
        verify
            .exec(
                "SELECT u.id, u.email, u.name, r.name FROM users u "
                "LEFT JOIN user_roles ur ON ur.user_id = u.id LEFT JOIN roles r ON r.id = ur.role_id"
            )
            .one_row();
    CHECK(row[0].as<std::int64_t>() == winner->value());
    CHECK(row[1].as<std::string>() == "alice@example.com");
    CHECK(row[2].as<std::string>() == (a ? "Alice" : "Bob"));
    CHECK(row[3].as<std::string>() == "TRADER");
}

TEST_CASE(
    "Registration holds its capacity while the database transaction waits",
    "[integration][postgres]"
) {
    exchange::tests::requireTestDatabase();
    auto config = app::Config::load().database;
    config.timeout = 10s;
    RegistrationSchema schema(config);
    database::Database db(config, 1);
    schema.connect(db);
    database::IdentityRepository repository(db);
    identity::RegistrationService service(repository, 1);

    pqxx::work gate(schema.admin);
    gate.exec("LOCK TABLE users IN SHARE MODE");
    constexpr auto validPassword = "sample correct horse battery staple";
    auto first = startRegistration(
        service,
        {"first@example.com", "First", identity::Password{validPassword}}
    );
    waitForInserts(gate, 1);
    auto second = startRegistration(
        service,
        {"second@example.com", "Second", identity::Password{validPassword}}
    );
    const auto rejectedImmediately = second.wait_for(0s);
    gate.commit();
    REQUIRE(rejectedImmediately == std::future_status::ready);
    const auto rejection = second.get();
    REQUIRE_FALSE(rejection);
    CHECK(
        rejection.error() == identity::RegistrationFailure{identity::RegistrationError::Overloaded}
    );
    REQUIRE(first.wait_for(5s) == std::future_status::ready);
    REQUIRE(first.get());
    REQUIRE(
        registerUser(service, {"second@example.com", "Second", identity::Password{validPassword}})
    );
}

TEST_CASE(
    "Registration HTTP endpoint validates, registers and throttles requests",
    "[integration][postgres]"
) {
    exchange::tests::requireTestDatabase();
    const auto config = app::Config::load().database;
    RegistrationSchema schema(config);
    database::Database db(config, 1);
    schema.connect(db);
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
    const std::array codes{
        "",
        "CONFLICT",
        "INVALID_REGISTRATION",
        "UNSUPPORTED_MEDIA_TYPE",
        "INVALID_JSON",
        "REGISTRATION_RATE_LIMIT"
    };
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
            CHECK(json["code"].asString() == codes[i]);
            CHECK(json["correlation_id"].asString() == response->getHeader("x-correlation-id"));
            CHECK_FALSE(response->body().contains("sample correct"));
        }
    }
    CHECK_FALSE(replies.back().second->getHeader("retry-after").empty());
}
