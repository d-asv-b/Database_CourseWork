#include "db/database.hpp"

#include <catch2/catch_test_macros.hpp>
#include <future>
#include <semaphore>

using namespace exchange::database;
using namespace std::chrono_literals;

namespace {
    std::future<Status> submit(Database& db, Database::Work work) {
        auto result = std::make_shared<std::promise<Status>>();
        db.submit(std::move(work), [result](Status s) { result->set_value(s); });
        return result->get_future();
    }
}

TEST_CASE("Postgres transactions reuse the session after rollback", "[postgres]") {
    auto config = exchange::app::Config::load().database;
    config.timeout = 500ms;
    Database db(config, 1);
    db.connect();
    const std::string input = "O'Reilly";
    REQUIRE(submit(db, [&](Transaction& tx) {
        tx.exec("CREATE TEMP TABLE probe (value text PRIMARY KEY)");
        tx.exec("INSERT INTO probe VALUES ($1)", pqxx::params{input});
    }).get() == Status::ok);

    REQUIRE(submit(db, [&](Transaction& tx) {
        tx.exec("INSERT INTO probe VALUES ('rolled back')");
        tx.exec("INSERT INTO probe VALUES ($1)", pqxx::params{input});
    }).get() == Status::conflict);
    REQUIRE(submit(db, [](Transaction& tx) {
        tx.exec("SELECT pg_sleep(2)");
    }).get() == Status::timeout);

    // A temp table is visible only to the same PostgreSQL session.
    std::string value;
    REQUIRE(submit(db, [&](Transaction& tx) {
        value = tx.exec("SELECT value FROM probe").one_row()[0].as<std::string>();
    }).get() == Status::ok);
    REQUIRE(value == input);
}

TEST_CASE("Postgres pool bounds parallel work and rejects overflow", "[postgres]") {
    auto config = exchange::app::Config::load().database;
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
    // Allow worker one to dequeue before filling the one-slot queue again.
    REQUIRE(started.try_acquire_for(2s));
    auto b = hold(second);
    REQUIRE(started.try_acquire_for(2s));
    auto queued = submit(db, [](Transaction& tx) { tx.exec("SELECT 1"); });
    auto rejected = submit(db, [](Transaction&) {});
    REQUIRE(rejected.wait_for(0s) == std::future_status::ready);
    REQUIRE(rejected.get() == Status::overloaded);
    release.set_value();
    db.disconnect();
    REQUIRE(a.get() == Status::ok);
    REQUIRE(b.get() == Status::ok);
    REQUIRE(first != second);
    REQUIRE(queued.get() == Status::ok);
}
