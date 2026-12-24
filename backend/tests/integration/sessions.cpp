#include "identity_schema.hpp"
#include "test_database.hpp"

#include "app/config.hpp"
#include "db/database.hpp"
#include "db/identity_repository.hpp"
#include "db/session_repository.hpp"
#include "domain/id.hpp"
#include "identity/auth.hpp"
#include "identity/authentication_service.hpp"
#include "identity/password_hasher.hpp"
#include "identity/session_service.hpp"

#include <chrono>
#include <cstdint>
#include <expected>
#include <future>
#include <memory>
#include <optional>
#include <string>
#include <thread>
#include <utility>
#include <variant>
#include <vector>

#include <catch2/catch_test_macros.hpp>
#include <pqxx/pqxx>

using namespace exchange;
using namespace std::chrono_literals;

namespace {
    template <typename Result> auto start(auto submit) {
        auto output = std::make_shared<std::promise<Result>>();
        auto pending = output->get_future();
        submit([output](Result result) { output->set_value(std::move(result)); });
        return pending;
    }

    template <typename Result> Result wait(std::future<Result> pending) {
        REQUIRE(pending.wait_for(5s) == std::future_status::ready);
        return pending.get();
    }

    template <typename Value>
    Value receive(std::future<std::expected<Value, database::Status>> pending) {
        auto result = wait(std::move(pending));
        REQUIRE(result.has_value());
        return *std::move(result);
    }

    types::UserId seedTrader(test::IdentitySchema& schema) {
        pqxx::work tx(schema.admin);
        const auto user = tx.exec(
            "INSERT INTO users (email, name, pwd_hash) "
            "VALUES ('trader@example.com', 'Trader', 'test-hash') RETURNING id"
        );
        const auto id = user.one_row()[0].as<std::int64_t>();
        tx.exec(
            "INSERT INTO user_roles (user_id, role_id) "
            "SELECT $1, id FROM roles WHERE name = 'TRADER'",
            pqxx::params{id}
        );
        tx.commit();
        return types::UserId{id};
    }

    using Repository = database::SessionRepository;

    template <typename Value> using RepositoryResult = std::expected<Value, database::Status>;

    std::int64_t create(Repository& repository, types::UserId id) {
        return receive(
                   start<RepositoryResult<database::SessionLifetime>>([&](auto done) {
                       repository.create(
                           id,
                           {"127.0.0.1", "Catch2"},
                           "access-1",
                           "refresh-1",
                           60s,
                           120s,
                           std::move(done)
                       );
                   })
        ).accessSeconds;
    }

    auto rotate(Repository& repository, std::string access, std::string refresh) {
        return start<RepositoryResult<database::SessionLifetime>>([&](auto done) {
            repository
                .rotate("refresh-1", std::move(access), std::move(refresh), 60s, std::move(done));
        });
    }

    std::optional<identity::AuthContext> authenticate(Repository& repository, std::string hash) {
        return receive(
            start<RepositoryResult<std::optional<identity::AuthContext>>>([&](auto done) {
                repository.authenticate(std::move(hash), std::move(done));
            })
        );
    }

    bool revoke(Repository& repository, std::string hash) {
        return receive(start<RepositoryResult<bool>>([&](auto done) {
            repository.revoke(std::move(hash), std::move(done));
        }));
    }
}

TEST_CASE("Access credentials follow current roles and user status", "[integration][postgres]") {
    const auto config = test::databaseConfig();
    test::IdentitySchema schema(config);
    database::Database db(schema.config, 1);
    db.connect();
    Repository repository(db);
    const auto userId = seedTrader(schema);

    database::IdentityRepository users(db);
    auto find = [&](std::string email) {
        return receive(
            start<RepositoryResult<std::optional<database::Credentials>>>([&](auto done) {
                users.findCredentials(std::move(email), std::move(done));
            })
        );
    };
    const auto credentials = find("trader@example.com");
    REQUIRE(credentials);
    CHECK(credentials->userId == userId);
    CHECK(credentials->passwordHash == "test-hash");
    CHECK(credentials->active);
    CHECK_FALSE(find("unknown@example.com"));

    REQUIRE(create(repository, userId) == 60);
    const auto trader = authenticate(repository, "access-1");
    REQUIRE(trader);
    CHECK(trader->userId == userId);
    CHECK(trader->email == "trader@example.com");
    CHECK(trader->name == "Trader");
    CHECK(trader->roles == std::vector<std::string>{"TRADER"});
    CHECK(trader->permissions == 0);

    pqxx::nontransaction admin(schema.admin);
    admin.exec("INSERT INTO roles (name, permission_code) VALUES ('REPORT', 16)");
    admin.exec(
        "INSERT INTO user_roles (user_id, role_id) "
        "SELECT $1, id FROM roles WHERE name IN ('ADMIN', 'REPORT')",
        pqxx::params{userId.value()}
    );
    const auto privileged = authenticate(repository, "access-1");
    REQUIRE(privileged);
    CHECK(privileged->sessionId == trader->sessionId);
    CHECK(privileged->roles == (std::vector<std::string>{"ADMIN", "REPORT", "TRADER"}));
    CHECK(privileged->permissions == 31);

    admin.exec(
        "DELETE FROM user_roles WHERE role_id = (SELECT id FROM roles WHERE name = 'ADMIN')"
    );
    const auto reduced = authenticate(repository, "access-1");
    REQUIRE(reduced);
    CHECK_FALSE(reduced->hasRole("ADMIN"));
    CHECK(reduced->permissions == 16);

    admin.exec("UPDATE users SET status = 'BLOCKED'");
    const auto blocked = find("trader@example.com");
    REQUIRE(blocked);
    CHECK_FALSE(blocked->active);
    CHECK_FALSE(authenticate(repository, "access-1"));
    CHECK(receive(rotate(repository, "access-2", "refresh-2")).accessSeconds == 0);
    CHECK(create(repository, userId) == 0);
}

TEST_CASE(
    "Refresh respects access expiry and the absolute session deadline",
    "[integration][postgres]"
) {
    const auto config = test::databaseConfig();
    test::IdentitySchema schema(config);
    database::Database db(schema.config, 1);
    db.connect();
    Repository repository(db);
    REQUIRE(create(repository, seedTrader(schema)) == 60);

    pqxx::nontransaction admin(schema.admin);
    admin.exec(
        "UPDATE user_sessions SET created_at = now() - INTERVAL '2 seconds', "
        "access_expires_at = now() - INTERVAL '1 second', expires_at = now() + INTERVAL '30 seconds'"
    );
    CHECK_FALSE(authenticate(repository, "access-1"));

    const auto expiry =
        admin.exec("SELECT expires_at::text FROM user_sessions").one_row()[0].as<std::string>();
    const auto ttl = receive(rotate(repository, "access-2", "refresh-2"));
    CHECK(ttl.accessSeconds > 0);
    CHECK(ttl.accessSeconds <= 30);
    CHECK(ttl.refreshSeconds == ttl.accessSeconds);
    const auto deadlines =
        admin.exec("SELECT expires_at::text, access_expires_at::text FROM user_sessions");
    CHECK(deadlines.one_row()[0].as<std::string>() == expiry);
    CHECK(deadlines.one_row()[1].as<std::string>() == expiry);
    CHECK(authenticate(repository, "access-2"));

    admin.exec("UPDATE user_sessions SET access_expires_at = now(), expires_at = now()");
    CHECK_FALSE(authenticate(repository, "access-2"));
    CHECK(receive(start<RepositoryResult<database::SessionLifetime>>([&](auto done) {
              repository.rotate("refresh-2", "access-3", "refresh-3", 60s, std::move(done));
          })).accessSeconds == 0);
}

TEST_CASE(
    "Concurrent refresh commits only one replacement and logout revokes it",
    "[integration][postgres]"
) {
    auto config = test::databaseConfig();
    config.timeout = 10s;
    test::IdentitySchema schema(config);
    database::Database firstDb(schema.config, 1);
    database::Database secondDb(schema.config, 1);
    firstDb.connect();
    secondDb.connect();
    Repository firstRepo(firstDb);
    Repository secondRepo(secondDb);
    REQUIRE(create(firstRepo, seedTrader(schema)) == 60);

    // Оба запроса должны дойти до PostgreSQL до снятия блокировки.
    pqxx::work gate(schema.admin);
    gate.exec("LOCK TABLE user_sessions IN SHARE MODE");
    auto first = rotate(firstRepo, "access-a", "refresh-a");
    auto second = rotate(secondRepo, "access-b", "refresh-b");
    const auto deadline = std::chrono::steady_clock::now() + 5s;
    while (
        gate.exec(
                "SELECT count(*) FROM pg_locks WHERE relation = 'user_sessions'::regclass "
                "AND database = (SELECT oid FROM pg_database WHERE datname = current_database()) "
                "AND mode = 'RowExclusiveLock' AND NOT granted"
        )
            .one_row()[0]
            .as<int>() != 2) {
        REQUIRE(std::chrono::steady_clock::now() < deadline);
        std::this_thread::sleep_for(10ms);
    }
    gate.commit();

    const auto firstTtl = receive(std::move(first)).accessSeconds;
    const auto secondTtl = receive(std::move(second)).accessSeconds;
    REQUIRE(((firstTtl == 60 && secondTtl == 0) || (firstTtl == 0 && secondTtl == 60)));
    const bool firstWon = firstTtl != 0;
    const auto access = firstWon ? "access-a" : "access-b";
    const auto refresh = firstWon ? "refresh-a" : "refresh-b";
    CHECK(authenticate(firstRepo, access));
    CHECK_FALSE(authenticate(firstRepo, firstWon ? "access-b" : "access-a"));
    CHECK_FALSE(authenticate(firstRepo, "access-1"));
    CHECK_FALSE(revoke(firstRepo, "refresh-1"));
    CHECK(revoke(firstRepo, refresh));
    CHECK_FALSE(revoke(firstRepo, refresh));
    CHECK_FALSE(authenticate(secondRepo, access));
    CHECK(receive(start<RepositoryResult<database::SessionLifetime>>([&](auto done) {
              secondRepo.rotate(refresh, "access-3", "refresh-3", 60s, std::move(done));
          })).accessSeconds == 0);
}

namespace {
    void waitForBlockedSession(pqxx::work& gate) {
        const auto deadline = std::chrono::steady_clock::now() + 5s;
        while (!gate.exec(
                        "SELECT EXISTS (SELECT FROM pg_stat_activity "
                        "WHERE pg_backend_pid() = ANY(pg_blocking_pids(pid)))"
        )
                    .one_row()[0]
                    .as<bool>()) {
            REQUIRE(std::chrono::steady_clock::now() < deadline);
            std::this_thread::sleep_for(10ms);
        }
    }
}

TEST_CASE("Logout follows a concurrent rotation of the same session", "[integration][postgres]") {
    auto config = test::databaseConfig();
    config.timeout = 10s;
    test::IdentitySchema schema(config);
    database::Database db(schema.config, 1);
    db.connect();
    Repository repository(db);
    REQUIRE(create(repository, seedTrader(schema)) == 60);

    // Новая пара уже записана, но пока не видна запросу logout из другого соединения.
    pqxx::work gate(schema.admin);
    gate.exec(
        "UPDATE user_sessions SET access_token_hash = 'access-2', refresh_token_hash = 'refresh-2'"
    );
    auto logout = start<RepositoryResult<bool>>([&](auto done) {
        repository.revoke("refresh-1", std::move(done));
    });
    waitForBlockedSession(gate);
    gate.commit();

    REQUIRE(receive(std::move(logout)));
    CHECK_FALSE(authenticate(repository, "access-2"));
    CHECK_FALSE(revoke(repository, "refresh-2"));
}

TEST_CASE("Refresh rechecks expiry after a row lock", "[integration][postgres]") {
    auto config = test::databaseConfig();
    config.timeout = 10s;
    test::IdentitySchema schema(config);
    database::Database db(schema.config, 1);
    db.connect();
    Repository repository(db);
    REQUIRE(create(repository, seedTrader(schema)) == 60);

    pqxx::work gate(schema.admin);
    gate.exec("SELECT id FROM user_sessions FOR UPDATE");
    auto pending = rotate(repository, "access-2", "refresh-2");
    waitForBlockedSession(gate);
    gate.exec(
        "UPDATE user_sessions SET access_expires_at = statement_timestamp(), "
        "expires_at = statement_timestamp()"
    );
    gate.commit();

    CHECK(receive(std::move(pending)).accessSeconds == 0);
}

TEST_CASE("Login rechecks status and handles shutdown after lookup", "[integration][postgres]") {
    test::IdentitySchema schema(test::databaseConfig());
    database::Database db(schema.config, 1);
    db.connect();
    database::IdentityRepository users(db);
    Repository repository(db);
    identity::PasswordHasher hasher;
    identity::SessionService sessions(repository, 60s, 120s);
    identity::AuthenticationService login(users, sessions, hasher, {});
    constexpr auto password = "sample trader password";
    seedTrader(schema);

    // Задерживаем очередь проверки паролей до завершения поиска пользователя.
    std::promise<void> release;
    auto gate = release.get_future().share();
    auto hash = start<identity::PasswordHashResult>([&](auto done) {
        hasher.hash(identity::Password{password}, [gate, done](auto result) {
            done(std::move(result));
            gate.wait_for(10s);
        });
    });
    auto encoded = wait(std::move(hash));
    REQUIRE(encoded);
    pqxx::nontransaction admin(schema.admin);
    admin.exec("UPDATE users SET pwd_hash = $1", pqxx::params{*encoded});

    auto pending = start<identity::AuthResult<identity::SessionTokens>>([&](auto done) {
        login.login(
            {"trader@example.com", identity::Password{password}},
            {"127.0.0.1", "Catch2"},
            std::move(done)
        );
    });
    // У единственного потока БД эта задача выполнится строго после findCredentials.
    auto barrier = start<database::Status>([&](auto done) { db.check_ready(std::move(done)); });
    REQUIRE(wait(std::move(barrier)) == database::Status::OK);
    SECTION("blocked while password verification is pending") {
        admin.exec("UPDATE users SET status = 'BLOCKED'");
        release.set_value();
        auto result = wait(std::move(pending));
        REQUIRE_FALSE(result);
        CHECK(
            std::get<identity::AuthError>(result.error()) == identity::AuthError::InvalidCredentials
        );
    }
    SECTION("database stops before verification completes") {
        db.disconnect();
        release.set_value();
        hasher.waitForTasks();
        auto result = wait(std::move(pending));
        REQUIRE_FALSE(result);
        CHECK(std::get<database::Status>(result.error()) == database::Status::Unavailable);
    }
    CHECK(admin.exec("SELECT id FROM user_sessions").empty());
}
