#include "market_queue.hpp"

#include "app/metrics.hpp"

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
                std::string correlation;
        };

        void notify(const Completion& done, Status status) {
            try {
                done(status);
            }
            catch (...) {
                spdlog::error(
                    "Market command completion callback failed correlation_id={}",
                    metrics::correlationId()
                );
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
            std::condition_variable idle;
            std::map<MarketId, Lane> markets;
            std::map<MarketId, BookSlot> books;
            std::deque<MarketId> ready;
            std::size_t outstanding{};
            const std::size_t capacity;
            const Clock::duration timeout;
            bool stopped{};

            State(std::size_t limit, Clock::duration time) : capacity(limit), timeout(time) {}

            Status enqueue(MarketId market, Start& start, Completion& done) {
                std::lock_guard lock(mutex);
                const auto existing = markets.find(market);
                const bool paused = existing != markets.end() && existing->second.paused;
                if (stopped || paused) {
                    return Status::Unavailable;
                }

                if (outstanding >= capacity) {
                    return Status::Overloaded;
                }

                auto& lane = markets[market];
                const bool firstWaiting = lane.waiting.empty();
                lane.waiting.push_back(
                    {std::move(start),
                     std::move(done),
                     Clock::now() + timeout,
                     metrics::correlationId()}
                );
                ++outstanding;

                if (firstWaiting) {
                    if (!lane.running) {
                        ready.push_back(market);
                    }

                    // Даже у занятого рынка появилась первая команда со сроком ожидания.
                    wake.notify_one();
                }

                return Status::OK;
            }

            // Внутри одного рынка сроки возрастают в порядке постановки команд.
            Lane* nextBlocked() {
                Lane* next = nullptr;
                for (auto& [market, lane] : markets) {
                    if (!lane.running || lane.waiting.empty()) {
                        continue;
                    }

                    if (!next || lane.waiting.front().deadline < next->waiting.front().deadline) {
                        next = &lane;
                    }
                }

                return next;
            }

            BookSlot acquireBook(MarketId market) {
                std::lock_guard lock(mutex);
                auto& slot = books[market];
                if (!slot) {
                    slot = std::make_shared<std::optional<matching::OrderBook>>();
                }

                return slot;
            }

            // Мьютекс очереди удерживает вызывающий код.
            void pauseLocked(MarketId market, std::deque<Job>& rejected) {
                auto& lane = markets[market];
                lane.paused = true;
                rejected.swap(lane.waiting);
                outstanding -= rejected.size();
                std::erase(ready, market);
                books.erase(market);
            }

            void rejectWaiting(const std::deque<Job>& jobs, Clock::time_point removed) const {
                for (const auto& job : jobs) {
                    metrics::Trace trace(job.correlation);
                    metrics::observe(
                        metrics::Stage::MarketWait,
                        removed - (job.deadline - timeout),
                        metrics::Outcome::Error
                    );
                    notify(job.done, Status::Unavailable);
                }
            }

            void pause(MarketId market) {
                std::deque<Job> rejected;
                {
                    std::lock_guard lock(mutex);
                    pauseLocked(market, rejected);
                }

                idle.notify_all();
                rejectWaiting(rejected, Clock::now());
            }

            void finish(MarketId market, Status status) {
                std::deque<Job> rejected;
                {
                    std::lock_guard lock(mutex);
                    auto lane = markets.find(market);

                    const auto book = books.find(market);
                    if (book != books.end() && !book->second->has_value()) {
                        books.erase(book);
                    }

                    --outstanding;
                    lane->second.running = false;

                    if (status == Status::CommitUnknown || lane->second.paused) {
                        pauseLocked(market, rejected);
                    }
                    else if (!lane->second.waiting.empty() && !stopped) {
                        ready.push_back(market);
                        wake.notify_one();
                    }
                    else if (lane->second.waiting.empty()) {
                        markets.erase(lane);
                    }
                }

                idle.notify_all();
                rejectWaiting(rejected, Clock::now());
            }

            static void dispatch(const std::shared_ptr<State>& state) {
                for (;;) {
                    std::unique_lock lock(state->mutex);
                    if (state->stopped) {
                        return;
                    }

                    auto* blocked = state->nextBlocked();
                    if (blocked && blocked->waiting.front().deadline <= Clock::now()) {
                        auto expired = std::move(blocked->waiting.front());
                        blocked->waiting.pop_front();
                        --state->outstanding;
                        state->idle.notify_all();
                        lock.unlock();

                        metrics::Trace trace(expired.correlation);
                        metrics::observe(
                            metrics::Stage::MarketWait,
                            Clock::now() - (expired.deadline - state->timeout),
                            metrics::Outcome::Error
                        );
                        notify(expired.done, Status::Timeout);
                        continue;
                    }

                    if (state->ready.empty()) {
                        if (blocked) {
                            const auto deadline = blocked->waiting.front().deadline;
                            state->wake.wait_until(lock, deadline);
                        }
                        else {
                            state->wake.wait(lock);
                        }
                        continue;
                    }

                    const auto market = state->ready.front();
                    state->ready.pop_front();
                    auto& lane = state->markets.at(market);
                    auto job = std::move(lane.waiting.front());
                    lane.waiting.pop_front();
                    lane.running = true;
                    lock.unlock();

                    metrics::Trace trace(job.correlation);
                    const auto started = Clock::now();
                    const bool expired = started >= job.deadline;
                    metrics::observe(
                        metrics::Stage::MarketWait,
                        started - (job.deadline - state->timeout),
                        expired ? metrics::Outcome::Error : metrics::Outcome::Success
                    );
                    auto completed = std::make_shared<std::atomic_flag>();
                    const auto finish = [state,
                                         market,
                                         completed,
                                         started,
                                         expired,
                                         id = std::move(job.correlation),
                                         done = std::move(job.done)](Status status) {
                        if (!completed->test_and_set()) {
                            metrics::Trace completionTrace(id);
                            if (!expired) {
                                metrics::observe(
                                    metrics::Stage::MarketExecution,
                                    Clock::now() - started,
                                    metrics::outcome(status)
                                );
                            }
                            notify(done, status);
                            state->finish(market, status);
                        }
                    };

                    if (expired) {
                        finish(Status::Timeout);
                        continue;
                    }

                    try {
                        job.start(finish);
                    }
                    catch (...) {
                        spdlog::error(
                            "Market command failed correlation_id={}",
                            metrics::correlationId()
                        );
                        finish(Status::CommitUnknown);
                    }
                }
            }
    };

    MarketQueue::MarketQueue(std::size_t capacity, std::chrono::milliseconds waitTimeout)
        : _state(std::make_shared<State>(capacity, waitTimeout)) {
        const bool invalidTimeout = waitTimeout <= std::chrono::milliseconds::zero();
        if (!capacity || invalidTimeout) {
            throw std::invalid_argument("Invalid market queue limits");
        }

        _dispatcher = std::jthread([state = _state] { State::dispatch(state); });
    }

    MarketQueue::~MarketQueue() {
        stop();
    }

    void MarketQueue::submit(MarketId market, Start start, Completion done) {
        const auto status = _state->enqueue(market, start, done);
        if (status != Status::OK) {
            metrics::observe(
                metrics::Stage::MarketWait,
                Clock::duration::zero(),
                metrics::outcome(status)
            );
            notify(done, status);
        }
    }

    void MarketQueue::submitWithBook(MarketId market, BookStart start, Completion done) {
        submit(
            market,
            [state = _state, market, start = std::move(start)](Completion finish) {
                start(state->acquireBook(market), std::move(finish));
            },
            std::move(done)
        );
    }

    void MarketQueue::submitRecovery(MarketId market, BookStart start, Completion done) {
        submitWithBook(
            market,
            std::move(start),
            [state = _state, market, done = std::move(done)](Status status) {
                if (status != Status::OK) {
                    state->pause(market);
                }
                done(status);
            }
        );
    }

    void MarketQueue::waitIdle() {
        std::unique_lock lock(_state->mutex);
        _state->idle.wait(lock, [this] { return _state->outstanding == 0; });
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

        const auto removed = Clock::now();
        _state->wake.notify_all();
        _state->idle.notify_all();
        _dispatcher.join();

        for (const auto& [market, jobs] : rejected) {
            _state->rejectWaiting(jobs, removed);
        }
    }
}
