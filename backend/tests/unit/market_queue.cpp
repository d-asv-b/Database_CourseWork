#include "oms/market_queue.hpp"

#include <chrono>
#include <future>
#include <memory>
#include <utility>
#include <vector>

#include <catch2/catch_test_macros.hpp>

using namespace exchange;
using namespace std::chrono_literals;
using database::Status;
using types::MarketId;

namespace {
    struct Result {
            std::shared_ptr<std::promise<Status>> promise =
                std::make_shared<std::promise<Status>>();
            std::future<Status> future = promise->get_future();

            database::Completion done() {
                return [promise = promise](Status status) {
                    promise->set_value(status);
                };
            }

            Status get() {
                REQUIRE(future.wait_for(3s) == std::future_status::ready);
                return future.get();
            }
    };
}

TEST_CASE("Market queue counts in-flight commands against capacity") {
    oms::MarketQueue queue(3, 5s);
    constexpr MarketId market{1};
    constexpr MarketId other{2};
    std::promise<database::Completion> started;
    auto starter = started.get_future();
    Result first;
    queue.submit(
        market,
        [&](database::Completion finish) { started.set_value(std::move(finish)); },
        first.done()
    );
    REQUIRE(starter.wait_for(3s) == std::future_status::ready);
    const auto finish = starter.get();

    const auto immediate = [](database::Completion done) {
        done(Status::OK);
    };
    Result second;
    Result third;
    Result full;
    std::vector<int> order;
    queue.submit(
        market,
        [&](database::Completion done) {
            order.push_back(2);
            done(Status::OK);
        },
        second.done()
    );
    queue.submit(
        market,
        [&](database::Completion done) {
            order.push_back(3);
            done(Status::OK);
        },
        third.done()
    );
    queue.submit(other, immediate, full.done());
    CHECK(full.get() == Status::Overloaded);
    CHECK(second.future.wait_for(0ms) == std::future_status::timeout);

    finish(Status::OK);
    finish(Status::OK);
    CHECK(first.get() == Status::OK);
    CHECK(second.get() == Status::OK);
    CHECK(third.get() == Status::OK);
    CHECK(order == std::vector<int>{2, 3});
}

TEST_CASE("Uncertain commits pause only the affected market") {
    oms::MarketQueue queue(4, 5s);
    constexpr MarketId market{1};
    std::promise<database::Completion> started;
    auto starter = started.get_future();
    Result first;
    queue.submit(
        market,
        [&](database::Completion finish) { started.set_value(std::move(finish)); },
        first.done()
    );
    REQUIRE(starter.wait_for(3s) == std::future_status::ready);
    const auto finish = starter.get();

    const auto immediate = [](database::Completion done) {
        done(Status::OK);
    };
    Result blocked;
    Result different;
    queue.submit(market, immediate, blocked.done());
    queue.submit(MarketId{2}, immediate, different.done());
    CHECK(different.get() == Status::OK);
    CHECK(blocked.future.wait_for(0ms) == std::future_status::timeout);
    finish(Status::CommitUnknown);
    CHECK(first.get() == Status::CommitUnknown);
    CHECK(blocked.get() == Status::Unavailable);

    Result rejected;
    queue.submit(market, immediate, rejected.done());
    CHECK(rejected.get() == Status::Unavailable);
}

TEST_CASE("Market queue expires waiting work before starting it") {
    oms::MarketQueue queue(4, 250ms);
    constexpr MarketId market{1};
    std::promise<database::Completion> started;
    auto starter = started.get_future();
    Result first;
    Result expired;
    queue.submit(
        market,
        [&](database::Completion finish) { started.set_value(std::move(finish)); },
        first.done()
    );
    REQUIRE(starter.wait_for(3s) == std::future_status::ready);
    const auto finish = starter.get();
    queue.submit(market, [](database::Completion done) { done(Status::OK); }, expired.done());
    CHECK(expired.future.wait_for(500ms) == std::future_status::timeout);
    finish(Status::OK);
    CHECK(expired.get() == Status::Timeout);
}
