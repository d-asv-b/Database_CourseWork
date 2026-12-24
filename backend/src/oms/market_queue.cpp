#include "market_queue.hpp"

#include <atomic>
#include <condition_variable>
#include <deque>
#include <map>
#include <mutex>
#include <stdexcept>
#include <utility>

#include <spdlog/spdlog.h>

namespace exchange::oms {
    namespace {
        using database::Completion;
        using database::Status;
        using Clock = std::chrono::steady_clock;
        using types::MarketId;

        struct Job {
                MarketQueue::Start start;
                Completion done;
                Clock::time_point deadline;
        };

        void notify(const Completion& done, Status status) {
            try {
                done(status);
            }
            catch (...) {
                spdlog::error("Market command completion callback failed");
            }
        }
    }

    struct MarketQueue::State {
            struct Lane {
                    std::deque<Job> waiting;
                    bool running{};
                    bool paused{};
            };

            std::mutex mutex;
            std::condition_variable wake;
            std::map<MarketId, Lane> markets;
            std::deque<MarketId> ready;
            std::size_t outstanding{};
            const std::size_t capacity;
            const Clock::duration timeout;
            bool stopped{};

            State(std::size_t limit, Clock::duration time) : capacity(limit), timeout(time) {}

            void finish(MarketId market, Status status) {
                std::deque<Job> rejected;
                {
                    std::lock_guard lock(mutex);
                    auto lane = markets.find(market);
                    --outstanding;
                    lane->second.running = false;
                    if (status == Status::CommitUnknown) {
                        lane->second.paused = true;
                        rejected.swap(lane->second.waiting);
                        outstanding -= rejected.size();
                    }
                    else if (!lane->second.waiting.empty() && !stopped) {
                        ready.push_back(market);
                        wake.notify_one();
                    }
                    else if (lane->second.waiting.empty()) {
                        markets.erase(lane);
                    }
                }
                for (const auto& job : rejected) {
                    notify(job.done, Status::Unavailable);
                }
            }

            static void dispatch(const std::shared_ptr<State>& state) {
                for (;;) {
                    std::unique_lock lock(state->mutex);
                    state->wake.wait(lock, [&] { return state->stopped || !state->ready.empty(); });
                    if (state->stopped) {
                        return;
                    }

                    const auto market = state->ready.front();
                    state->ready.pop_front();
                    auto& lane = state->markets.at(market);
                    auto job = std::move(lane.waiting.front());
                    lane.waiting.pop_front();
                    lane.running = true;
                    lock.unlock();

                    auto completed = std::make_shared<std::atomic_flag>();
                    const auto finish =
                        [state, market, completed, done = std::move(job.done)](Status status) {
                            if (!completed->test_and_set()) {
                                notify(done, status);
                                state->finish(market, status);
                            }
                        };

                    if (Clock::now() >= job.deadline) {
                        finish(Status::Timeout);
                        continue;
                    }
                    try {
                        job.start(finish);
                    }
                    catch (...) {
                        // После исключения запуск мог уже изменить БД.
                        finish(Status::CommitUnknown);
                    }
                }
            }
    };

    MarketQueue::MarketQueue(std::size_t capacity, std::chrono::milliseconds waitTimeout)
        : _state(std::make_shared<State>(capacity, waitTimeout)) {
        if (!capacity || waitTimeout <= std::chrono::milliseconds::zero()) {
            throw std::invalid_argument("Invalid market queue limits");
        }
        _dispatcher = std::jthread([state = _state] { State::dispatch(state); });
    }

    MarketQueue::~MarketQueue() {
        stop();
    }

    void MarketQueue::submit(MarketId market, Start start, Completion done) {
        auto rejection = Status::Unavailable;
        {
            std::lock_guard lock(_state->mutex);
            const auto existing = _state->markets.find(market);
            const bool paused = existing != _state->markets.end() && existing->second.paused;
            if (!_state->stopped && !paused) {
                if (_state->outstanding < _state->capacity) {
                    auto& lane = _state->markets[market];
                    const bool idle = !lane.running && lane.waiting.empty();
                    lane.waiting.push_back(
                        {std::move(start), std::move(done), Clock::now() + _state->timeout}
                    );
                    ++_state->outstanding;
                    if (idle) {
                        _state->ready.push_back(market);
                        _state->wake.notify_one();
                    }
                    return;
                }
                rejection = Status::Overloaded;
            }
        }
        notify(done, rejection);
    }

    void MarketQueue::stop() {
        std::map<MarketId, std::deque<Job>> rejected;
        {
            std::lock_guard lock(_state->mutex);
            if (_state->stopped) {
                return;
            }
            _state->stopped = true;
            _state->ready.clear();
            for (auto& [market, lane] : _state->markets) {
                _state->outstanding -= lane.waiting.size();
                rejected[market].swap(lane.waiting);
            }
        }
        _state->wake.notify_all();
        _dispatcher.join();
        for (const auto& [market, jobs] : rejected) {
            for (const auto& job : jobs) {
                notify(job.done, Status::Unavailable);
            }
        }
    }
}
