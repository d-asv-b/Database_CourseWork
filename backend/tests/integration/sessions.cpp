#include "app/config.hpp"
#include "db/database.hpp"
#include "db/session_repository.hpp"
#include "domain/id.hpp"
#include "identity/auth.hpp"

#include "identity_schema.hpp"

#include <chrono>
#include <cstdint>
#include <expected>
#include <future>
#include <memory>
#include <optional>
#include <string>
#include <thread>
#include <utility>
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
        return receive(start<RepositoryResult<std::int64_t>>([&](auto done) {
            repository.create(
                id,
                {"127.0.0.1", "Catch2"},
                "access-1",
                "refresh-1",
                60s,
                120s,
                std::move(done)
            );
        }));
    }

    auto rotate(Repository& repository, std::string access, std::string refresh) {
        return start<RepositoryResult<std::int64_t>>([&](auto done) {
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
    const auto config = app::Config::load().database;
    test::IdentitySchema schema(config);
    database::Database db(config, 1);
    schema.connect(db);
    Repository repository(db);
    const auto userId = seedTrader(schema);

    auto find = [&](std::string email) {
        return receive(
            start<RepositoryResult<std::optional<database::Credentials>>>([&](auto done) {
                repository.findCredentials(std::move(email), std::move(done));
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

    admin.exec("UPDATE users SET status = 'BLOCKED'");
    const auto blocked = find("trader@example.com");
    REQUIRE(blocked);
    CHECK_FALSE(blocked->active);
    CHECK_FALSE(authenticate(repository, "access-1"));
    CHECK(receive(rotate(repository, "access-2", "refresh-2")) == 0);
    CHECK(create(repository, userId) == 0);
}

TEST_CASE(
    "Refresh respects access expiry and the absolute session deadline",
    "[integration][postgres]"
) {
    const auto config = app::Config::load().database;
    test::IdentitySchema schema(config);
    database::Database db(config, 1);
    schema.connect(db);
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
    CHECK(ttl > 0);
    CHECK(ttl < 60);
    const auto deadlines =
        admin.exec("SELECT expires_at::text, access_expires_at::text FROM user_sessions");
    CHECK(deadlines.one_row()[0].as<std::string>() == expiry);
    CHECK(deadlines.one_row()[1].as<std::string>() == expiry);
    CHECK(authenticate(repository, "access-2"));

    admin.exec("UPDATE user_sessions SET access_expires_at = now(), expires_at = now()");
    CHECK_FALSE(authenticate(repository, "access-2"));
    CHECK(receive(start<RepositoryResult<std::int64_t>>([&](auto done) {
              repository.rotate("refresh-2", "access-3", "refresh-3", 60s, std::move(done));
          })) == 0);
}

TEST_CASE(
    "Concurrent refresh commits only one replacement and logout revokes it",
    "[integration][postgres]"
) {
    auto config = app::Config::load().database;
    config.timeout = 10s;
    test::IdentitySchema schema(config);
    database::Database firstDb(config, 1);
    database::Database secondDb(config, 1);
    schema.connect(firstDb);
    schema.connect(secondDb);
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

    const auto firstTtl = receive(std::move(first));
    const auto secondTtl = receive(std::move(second));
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
    CHECK(receive(start<RepositoryResult<std::int64_t>>([&](auto done) {
              secondRepo.rotate(refresh, "access-3", "refresh-3", 60s, std::move(done));
          })) == 0);
}
