#pragma once

#include "../app/config.hpp"

#include <condition_variable>
#include <deque>
#include <functional>
#include <memory>
#include <mutex>
#include <thread>
#include <vector>
#include <pqxx/pqxx>

namespace exchange::database {
    enum class Status {
        ok, overloaded, timeout, conflict, constraint, retryable,
        unavailable, commit_unknown, internal
    };

    // One callback borrows the same transaction across all repositories.
    class Transaction {
        friend class Database;
        pqxx::work _work;
        explicit Transaction(pqxx::connection& conn) : _work(conn) {}
    public:
        pqxx::result exec(pqxx::zview sql, const pqxx::params& params = {}) {
            return _work.exec(sql, params);
        }
    };

    class Database {
    public:
        using Work = std::function<void(Transaction&)>;
        using Completion = std::function<void(Status)>;

        Database(const app::DatabaseConfig& config, std::size_t workers);
        ~Database();

        // Lifecycle calls belong to the application thread.
        void connect();
        void disconnect();
        void submit(Work work, Completion done);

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
    };
}
