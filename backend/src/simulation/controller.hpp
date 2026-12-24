#pragma once

#include "simulation/simulator.hpp"

#include <chrono>
#include <condition_variable>
#include <deque>
#include <expected>
#include <functional>
#include <mutex>
#include <optional>
#include <thread>

namespace exchange::simulation {
    enum class Command {
        Start,
        Pause,
        Resume,
        Stop,
        State
    };

    enum class State {
        Stopped,
        Running,
        Paused
    };

    enum class Error {
        Conflict,
        Unavailable,
        Configuration,
        Busy
    };

    const char* stateName(State state);

    class Controller {
        public:
            using Reply = std::function<void(std::expected<State, Error>)>;
            Controller(database::Database& db, oms::MarketQueue& queue);
            ~Controller();
            // После восстановления OMS и до регистрации маршрутов.
            void initialize();
            void submit(Command command, Reply reply);
            void shutdown();

        private:
            struct Request {
                    Command command;
                    Reply reply;
            };

            void run();
            void produce();
            void prepareSimulator();
            std::expected<State, Error> execute(Command command);
            void transition(State state);

            database::Database& _db;
            oms::MarketQueue& _queue;
            std::mutex _mutex;
            std::condition_variable _wake;
            std::deque<Request> _requests;
            bool _closing{};
            std::jthread _thread;
            State _state{State::Stopped};
            std::optional<Simulator> _simulator;
            std::chrono::milliseconds _interval{};
            std::chrono::steady_clock::time_point _next{};
    };
}
