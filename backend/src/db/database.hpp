#pragma once

#include "../app/config.hpp"

#include <deque>
#include <mutex>
#include <memory>
#include <thread>
#include <vector>
#include <functional>
#include <condition_variable>

#include <pqxx/pqxx>

namespace exchange::database {
    enum class Status {
        OK,
        Overloaded,
        Timeout,
        Conflict,
        Constraint,
        Retryable,
        Unavailable,
        CommitUnknown,
        Internal
    };

    // В рамках одной задачи все репозитории работают с одной и той же транзакцией.
    class Transaction {
        private:
            friend class Database;
            pqxx::work _work;
            explicit Transaction(pqxx::connection& conn) : _work(conn) {}

        public:
            pqxx::result exec(
                pqxx::zview sql,
                const pqxx::params& params = {}
            ) {
                return _work.exec(sql, params);
            }
    };

    using Completion = std::function<void(Status)>;
    using Work = std::function<void(Transaction&)>;

    class Database {
        private:
            using Connection = std::unique_ptr<pqxx::connection>;

            struct Job {
                Work work;
                Completion done;
                std::chrono::steady_clock::time_point deadline;
            };

            app::DatabaseConfig _config;
            std::size_t _size;
            std::mutex _mutex;
            std::condition_variable _wake;
            bool _running = false;
            std::deque<Job> _queue;
            std::vector<std::jthread> _workers;

            Connection open() const;
            void serve(Connection lease);
            Status run(Connection& lease, Job& job);

        public:
            Database(const app::DatabaseConfig& config, std::size_t workers);
            ~Database();

            void connect();
            void disconnect();

            // Выполняет work асинхронно в рамках одной транзакции.
            //
            // Если work завершается успешно, транзакция фиксируется.
            // Если work выбрасывает исключение, транзакция откатывается.
            //
            // Для принятой задачи рабочий поток вызывает done после обработки.
            // При отказе submit() сразу вызывает done в вызывающем потоке.
            void submit(Work work, Completion done);

            void check_ready(Completion done);
    };
}
