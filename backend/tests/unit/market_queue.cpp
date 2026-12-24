#include "oms/market_queue.hpp"
#include "app/metrics.hpp"

#include <atomic>
#include <barrier>
#include <chrono>
#include <cstddef>
#include <future>
#include <memory>
#include <string>
#include <thread>
#include <utility>
#include <vector>

#include <catch2/catch_test_macros.hpp>

using namespace exchange;
using namespace std::chrono_literals;
using database::Status;
using types::MarketId;

namespace {
    auto waitErrors() {
        return metrics::snapshot()["market_queue"]["total"]["error"].asUInt64();
    }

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
    const auto beforePause = waitErrors();
    finish(Status::CommitUnknown);
    CHECK(first.get() == Status::CommitUnknown);
    CHECK(waitErrors() == beforePause + 1);
    CHECK(blocked.get() == Status::Unavailable);

    Result rejected;
    queue.submit(market, immediate, rejected.done());
    CHECK(rejected.get() == Status::Unavailable);
}

TEST_CASE("Market queue expires waiting work before starting it") {
    oms::MarketQueue queue(2, 250ms);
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
    CHECK(expired.get() == Status::Timeout);

    // Освободившееся место доступно другому рынку до завершения первой команды.
    Result other;
    queue.submit(MarketId{2}, [](database::Completion done) { done(Status::OK); }, other.done());
    CHECK(other.get() == Status::OK);

    finish(Status::OK);
    CHECK(first.get() == Status::OK);
}

TEST_CASE("Concurrent submissions never run two commands on the same market") {
    constexpr int count = 8;
    std::barrier start(count);
    std::atomic<int> running{};
    std::atomic<bool> overlap{};
    std::vector<Result> results(count);
    oms::MarketQueue queue(count, 5s);
    std::vector<std::jthread> producers;

    for (auto& result : results) {
        producers.emplace_back([&] {
            auto started = std::make_shared<std::promise<database::Completion>>();
            auto completion = started->get_future();

            start.arrive_and_wait();
            queue.submit(
                MarketId{1},
                [&, started](database::Completion finish) {
                    if (++running != 1) {
                        overlap = true;
                    }
                    started->set_value(std::move(finish));
                },
                result.done()
            );

            if (completion.wait_for(3s) == std::future_status::ready) {
                auto finish = completion.get();
                --running;
                finish(Status::OK);
            }
        });
    }

    for (auto& producer : producers) {
        producer.join();
    }

    CHECK_FALSE(overlap.load());
    CHECK(running.load() == 0);
    for (auto& result : results) {
        CHECK(result.get() == Status::OK);
    }
}

TEST_CASE("Market queue keeps initialized books isolated between markets") {
    oms::MarketQueue queue(4, 5s);
    auto acquire = [&](MarketId market) {
        Result result;
        oms::MarketQueue::BookSlot slot;
        queue.submitWithBook(
            market,
            [&](auto book, database::Completion finish) {
                slot = book;
                if (!book->has_value()) {
                    book->emplace();
                }
                finish(Status::OK);
            },
            result.done()
        );
        REQUIRE(result.get() == Status::OK);
        return slot;
    };

    const auto first = acquire(MarketId{1});
    CHECK(acquire(MarketId{2}) != first);
    CHECK(acquire(MarketId{1}) == first);
}

TEST_CASE("Shutdown rejects queued work and waits for the admitted command") {
    oms::MarketQueue queue(2, 5s);
    constexpr MarketId market{1};
    std::promise<database::Completion> started;
    auto starter = started.get_future();
    Result inflight;
    Result queued;
    queue.submit(
        market,
        [&started](database::Completion finish) { started.set_value(std::move(finish)); },
        inflight.done()
    );
    REQUIRE(starter.wait_for(3s) == std::future_status::ready);
    const auto finish = starter.get();
    queue.submit(market, [](database::Completion done) { done(Status::OK); }, queued.done());
    const auto beforeStop = waitErrors();
    auto stopped = std::async(std::launch::async, [&queue] {
        queue.stop();
        queue.waitIdle();
    });
    const auto rejected = queued.future.wait_for(3s);
    const auto stillWaiting = stopped.wait_for(0ms);
    finish(Status::OK);
    CHECK(stillWaiting == std::future_status::timeout);
    REQUIRE(rejected == std::future_status::ready);
    CHECK(queued.get() == Status::Unavailable);
    CHECK(waitErrors() == beforeStop + 1);
    CHECK(inflight.get() == Status::OK);
    stopped.get();
}

TEST_CASE("Recovery failures before execution pause only the affected market") {
    std::size_t capacity = 2;
    auto expected = Status::Timeout;
    SECTION("Recovery expires behind an active command") {}
    SECTION("Queue has no slot for recovery") {
        capacity = 1;
        expected = Status::Overloaded;
    }

    oms::MarketQueue queue(capacity, 250ms);
    constexpr MarketId market{1};
    constexpr MarketId other{2};

    std::promise<database::Completion> started;
    auto starter = started.get_future();
    Result inflight;
    queue.submit(
        market,
        [&started](database::Completion finish) { started.set_value(std::move(finish)); },
        inflight.done()
    );
    REQUIRE(starter.wait_for(3s) == std::future_status::ready);
    const auto finish = starter.get();
    Result recovery;
    std::atomic<bool> recoveryRan{};

    queue.submitRecovery(
        market,
        [&recoveryRan](auto, database::Completion done) {
            recoveryRan = true;
            done(Status::OK);
        },
        recovery.done()
    );

    const auto arrived = recovery.future.wait_for(3s);
    Result blocked;
    const auto succeed = [](database::Completion done) {
        done(Status::OK);
    };
    if (arrived == std::future_status::ready) {
        queue.submit(market, succeed, blocked.done());
    }
    finish(Status::OK);
    queue.waitIdle();

    REQUIRE(arrived == std::future_status::ready);
    CHECK(recovery.get() == expected);
    CHECK_FALSE(recoveryRan.load());
    CHECK(blocked.get() == Status::Unavailable);
    CHECK(inflight.get() == Status::OK);

    Result after;
    Result unaffected;
    queue.submit(market, succeed, after.done());
    queue.submit(other, succeed, unaffected.done());
    CHECK(after.get() == Status::Unavailable);
    CHECK(unaffected.get() == Status::OK);
}

TEST_CASE("Failed recovery counts every waiting command once with its own trace") {
    oms::MarketQueue queue(3, 5s);
    constexpr MarketId market{1};
    std::promise<database::Completion> started;
    auto starter = started.get_future();
    Result recovery;
    queue.submitRecovery(
        market,
        [&](auto, database::Completion finish) { started.set_value(std::move(finish)); },
        recovery.done()
    );
    REQUIRE(starter.wait_for(3s) == std::future_status::ready);
    auto finish = starter.get();
    const auto before = waitErrors();
    auto enqueue = [&](const std::string& id) {
        metrics::Trace trace(id);
        auto reply = std::make_shared<std::promise<std::string>>();
        auto future = reply->get_future();
        queue.submit(
            market,
            [](auto done) { done(Status::OK); },
            [reply](Status status) {
                reply->set_value(status == Status::Unavailable ? metrics::correlationId() : "");
            }
        );
        return future;
    };
    auto first = enqueue("first");
    auto second = enqueue("second");
    finish(Status::Internal);
    CHECK(recovery.get() == Status::Internal);
    CHECK(first.get() == "first");
    CHECK(second.get() == "second");
    CHECK(waitErrors() == before + 2);
}
