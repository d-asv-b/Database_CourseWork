#include "controller.hpp"

#include "db/database.hpp"
#include "db/simulation_repository.hpp"

#include <future>
#include <memory>
#include <stdexcept>
#include <type_traits>
#include <utility>
#include <variant>

#include <spdlog/spdlog.h>

namespace exchange::simulation {
    namespace {
        namespace repository = database::simulation_repository;
        using Clock = std::chrono::steady_clock;

        // Ждём только в потоке управления или при инициализации приложения.
        template <typename Query> auto query(database::Database& db, Query operation) {
            using Value = std::invoke_result_t<Query, database::Transaction&>;
            auto promise = std::make_shared<std::promise<std::expected<Value, database::Status>>>();
            auto future = promise->get_future();

            db.query(std::move(operation), [promise](auto result) {
                promise->set_value(std::move(result));
            });

            auto result = future.get();
            if (!result) {
                throw std::runtime_error("Simulation database operation failed");
            }
            return std::move(*result);
        }
    }

    Controller::Controller(database::Database& db, oms::MarketQueue& queue)
        : _db(db), _queue(queue) {}

    Controller::~Controller() {
        shutdown();
    }

    void Controller::initialize() {
        if (_thread.joinable() || _closing) {
            throw std::logic_error("Simulation controller already initialized or closed");
        }

        _state = query(_db, repository::restorePaused) ? State::Paused : State::Stopped;
        _thread = std::jthread([this] { run(); });
    }

    void Controller::shutdown() {
        {
            std::lock_guard lock(_mutex);
            _closing = true;
        }

        _wake.notify_one();
        if (_thread.joinable()) {
            _thread.join();
        }
    }

    void Controller::submit(Command command, Reply reply) {
        constexpr std::size_t capacity = 16;
        {
            std::lock_guard lock(_mutex);
            if (!_closing && _requests.size() < capacity) {
                _requests.push_back({command, std::move(reply)});
                _wake.notify_one();
                return;
            }
        }

        reply(std::unexpected(Error::Busy));
    }

    const char* stateName(State state) {
        switch (state) {
            case State::Running:
                return "RUNNING";
            case State::Paused:
                return "PAUSED";
            case State::Stopped:
                return "STOPPED";
        }
        throw std::logic_error("Invalid simulation state");
    }

    void Controller::transition(State state) {
        const auto name = stateName(state);
        query(_db, [name](database::Transaction& tx) { return repository::save(tx, name); });
        _state = state;
    }

    std::expected<State, Error> Controller::execute(Command command) {
        if (command == Command::State) {
            return _state;
        }

        if (command == Command::Stop) {
            transition(State::Stopped);
            _simulator.reset();
            return _state;
        }

        if (command == Command::Pause) {
            if (_state != State::Running) {
                return std::unexpected(Error::Conflict);
            }

            transition(State::Paused);
            return _state;
        }

        const auto required = command == Command::Start ? State::Stopped : State::Paused;
        if (_state != required) {
            return std::unexpected(Error::Conflict);
        }

        try {
            prepareSimulator();
        }
        catch (const std::invalid_argument&) {
            return std::unexpected(Error::Configuration);
        }
        catch (const std::overflow_error&) {
            return std::unexpected(Error::Configuration);
        }
        catch (const std::domain_error&) {
            return std::unexpected(Error::Configuration);
        }

        transition(State::Running);
        return _state;
    }

    void Controller::prepareSimulator() {
        if (_simulator) {
            _simulator->prepare();
            return;
        }

        auto config = query(_db, repository::load);
        const auto interval = config.interval;
        Simulator simulator(_db, _queue, std::move(config));
        simulator.prepare();

        _simulator.emplace(std::move(simulator));
        _interval = interval;
        _next = Clock::now();
    }

    void Controller::produce() {
        try {
            const auto result = _simulator->step();
            _next = Clock::now() + _interval;

            const bool failed =
                std::visit([](const auto& response) { return !response; }, result.outcome);
            if (!failed) {
                return;
            }
        }
        catch (const std::exception& error) {
            spdlog::error("Simulation step failed: {}", error.what());
        }

        _state = State::Paused;
        try {
            transition(State::Paused);
        }
        catch (const std::exception&) {
            spdlog::error("Could not persist paused simulation");
        }
    }

    void Controller::run() {
        std::unique_lock lock(_mutex);
        for (;;) {
            const auto ready = [this] {
                return _closing || !_requests.empty();
            };

            if (_state == State::Running) {
                _wake.wait_until(lock, _next, ready);
            }
            else {
                _wake.wait(lock, ready);
            }

            if (_closing && _requests.empty()) {
                return;
            }

            if (_requests.empty()) {
                lock.unlock();
                produce();
                lock.lock();
                continue;
            }

            auto request = std::move(_requests.front());
            _requests.pop_front();
            const bool closing = _closing;
            lock.unlock();

            std::expected<State, Error> result = std::unexpected(Error::Unavailable);
            if (!closing) {
                try {
                    result = execute(request.command);
                }
                catch (const std::exception& error) {
                    spdlog::error("Simulation command failed: {}", error.what());
                    if (_state == State::Running) {
                        _state = State::Paused;
                    }
                    if (_state == State::Stopped) {
                        _simulator.reset();
                    }
                }
            }

            try {
                request.reply(result);
            }
            catch (const std::exception& error) {
                spdlog::error("Simulation reply failed: {}", error.what());
            }

            lock.lock();
        }
    }
}
