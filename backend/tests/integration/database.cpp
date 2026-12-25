#include "test_database.hpp"

#include "app/metrics.hpp"
#include "db/database.hpp"

#include <catch2/catch_test_macros.hpp>
#include <future>
#include <semaphore>

using namespace exchange::database;
using namespace std::chrono_literals;

namespace {
    std::future<Status> submit(Database& db, Work work) {
        auto result = std::make_shared<std::promise<Status>>();
        db.submit(std::move(work), [result](Status s) { result->set_value(s); });
        return result->get_future();
    }
}

TEST_CASE("Postgres transactions reuse the session after rollback", "[postgres]") {
    auto config = exchange::test::databaseConfig();
    config.timeout = 500ms;
    Database db(config, 1);
    db.connect();
    const std::string input = "O'Reilly";
    REQUIRE(submit(db, [&](Transaction& tx) {
        tx.exec("CREATE TEMP TABLE probe (value text PRIMARY KEY)");
        tx.exec("INSERT INTO probe VALUES ($1)", pqxx::params{input});
    }).get() == Status::OK);

    REQUIRE(submit(db, [&](Transaction& tx) {
        tx.exec("INSERT INTO probe VALUES ('rolled back')");
        tx.exec("INSERT INTO probe VALUES ($1)", pqxx::params{input});
    }).get() == Status::Conflict);
    REQUIRE(submit(db, [](Transaction& tx) {
        tx.exec("SELECT pg_sleep(2)");
    }).get() == Status::Timeout);

    std::string value;
    REQUIRE(submit(db, [&](Transaction& tx) {
        value = tx.exec("SELECT value FROM probe").one_row()[0].as<std::string>();
    }).get() == Status::OK);
    REQUIRE(value == input);
}

TEST_CASE("Postgres pool bounds parallel work and rejects overflow", "[postgres]") {
    auto config = exchange::test::databaseConfig();
    config.pool_size = 2;
    config.queue_size = 1;
    std::binary_semaphore started(0);
    std::promise<void> release;
    auto gate = release.get_future().share();
    int first = 0, second = 0;
    Database db(config, 4);
    db.connect();
    auto hold = [&](int& pid) {
        return submit(db, [&, ptr = &pid](Transaction& tx) {
            *ptr = tx.exec("SELECT pg_backend_pid()").one_row()[0].as<int>();
            started.release();
            gate.wait_for(5s);
        });
    };
    auto a = hold(first);
    // В очереди одно место. Ждём, пока первый поток заберёт задачу и освободит его.
    REQUIRE(started.try_acquire_for(2s));
    auto b = hold(second);
    REQUIRE(started.try_acquire_for(2s));
    auto queued = submit(db, [](Transaction& tx) { tx.exec("SELECT 1"); });
    auto rejected = submit(db, [](Transaction&) {});
    REQUIRE(rejected.wait_for(0s) == std::future_status::ready);
    REQUIRE(rejected.get() == Status::Overloaded);
    release.set_value();
    db.disconnect();
    REQUIRE(a.get() == Status::OK);
    REQUIRE(b.get() == Status::OK);
    REQUIRE(first != second);
    REQUIRE(queued.get() == Status::OK);
}

TEST_CASE("A typed database result is withheld if commit fails", "[postgres]") {
    const auto config = exchange::test::databaseConfig();
    Database db(config, 1);
    db.connect();

    using Result = std::expected<int, Status>;
    auto result = std::make_shared<std::promise<Result>>();
    auto completed = result->get_future();
    db.query(
        [](Transaction& tx) {
            tx.exec("CREATE TEMP TABLE probe (id integer UNIQUE DEFERRABLE INITIALLY DEFERRED)");
            tx.exec("INSERT INTO probe VALUES (7), (7)");
            return 7;
        },
        [result](Result outcome) { result->set_value(std::move(outcome)); }
    );

    REQUIRE(completed.wait_for(5s) == std::future_status::ready);
    const auto outcome = completed.get();
    REQUIRE_FALSE(outcome.has_value());
    CHECK(outcome.error() == Status::Conflict);
}

TEST_CASE("Read-only work cannot change PostgreSQL state", "[postgres]") {
    Database db(exchange::test::databaseConfig(), 1);
    db.connect();
    auto result = std::make_shared<std::promise<std::expected<int, Status>>>();
    auto future = result->get_future();

    db.queryReadOnly(
        [](Transaction& tx) {
            constexpr auto write = "CREATE TABLE read_only_probe (id int)";
            tx.exec(write);
            return 0;
        },
        [result](auto value) { result->set_value(value); }
    );

    REQUIRE(future.wait_for(5s) == std::future_status::ready);
    CHECK_FALSE(future.get().has_value());
}

TEST_CASE("Database workers propagate and clear correlation IDs between jobs", "[postgres]") {
    namespace metrics = exchange::metrics;
    Database db(exchange::test::databaseConfig(), 1);
    db.connect();
    std::string seen;
    const auto readTrace = [&](Transaction&) {
        seen = metrics::correlationId();
    };
    {
        metrics::Trace trace("request-42");
        REQUIRE(submit(db, readTrace).get() == Status::OK);
        CHECK(seen == "request-42");
    }
    REQUIRE(submit(db, readTrace).get() == Status::OK);
    CHECK(seen == "-");
    REQUIRE(submit(db, [](Transaction&) {
                throw std::runtime_error("private-test-data");
            }).get() == Status::Internal);
    const auto data = metrics::snapshot();
    CHECK(data["transaction"]["total"]["error"].asUInt64() >= 1);
    CHECK(data["db_pool"]["saturated_total"].asUInt64() >= 1);
    CHECK(data.toStyledString().find("request-42") == std::string::npos);
}
