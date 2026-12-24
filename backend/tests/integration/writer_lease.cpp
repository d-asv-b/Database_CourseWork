#include "test_database.hpp"

#include "db/database.hpp"
#include "db/writer_lease.hpp"

#include <chrono>
#include <future>
#include <stdexcept>

#include <catch2/catch_test_macros.hpp>
#include <pqxx/pqxx>

using namespace exchange;
using namespace std::chrono_literals;

TEST_CASE(
    "A replacement writer waits for the previous writer transactions",
    "[integration][postgres]"
) {
    auto config = test::databaseConfig();
    config.timeout = 6s;
    database::WriterLease old(config);
    old.acquire();
    database::Database pool(config, 1, &old);
    pool.connect();
    std::promise<database::Status> initial;
    auto initialReady = initial.get_future();
    pool.check_ready([&](auto status) { initial.set_value(status); });
    REQUIRE(initialReady.wait_for(3s) == std::future_status::ready);
    REQUIRE(initialReady.get() == database::Status::OK);
    database::WriterLease replacement(config);
    REQUIRE_THROWS_AS(replacement.acquire(), std::runtime_error);

    pqxx::connection observer(config.connection_string);
    pqxx::work inflight(observer);
    constexpr auto lockShared = "SELECT pg_advisory_xact_lock_shared(480005, 2)";
    inflight.exec(lockShared);

    constexpr auto terminateOwner = R"sql(
        SELECT pg_terminate_backend(pid)
        FROM pg_locks
        WHERE locktype = 'advisory' AND classid = 480005 AND objid = 1 AND objsubid = 2
            AND granted
            AND database = (SELECT oid FROM pg_database WHERE datname = current_database())
    )sql";
    const auto result = inflight.exec(terminateOwner);
    const bool terminated = result.one_row_ref()[0].as<bool>();
    REQUIRE(terminated);

    auto acquired = std::async(std::launch::async, [&] { replacement.acquire(); });
    CHECK(acquired.wait_for(350ms) == std::future_status::timeout);
    inflight.commit();
    REQUIRE(acquired.wait_for(3s) == std::future_status::ready);
    acquired.get();
    REQUIRE(replacement.active());

    std::promise<database::Status> checked;
    auto ready = checked.get_future();
    pool.check_ready([&](auto status) { checked.set_value(status); });
    REQUIRE(ready.wait_for(3s) == std::future_status::ready);
    CHECK(ready.get() == database::Status::Unavailable);
    CHECK_FALSE(old.active());
}
