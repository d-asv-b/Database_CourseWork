#include "database.hpp"

#include <algorithm>
#include <unordered_map>
#include <spdlog/spdlog.h>

namespace exchange::database {
    namespace {
        Status classify(std::string_view code) {
            if (code == "23505") return Status::conflict;
            if (code.starts_with("23")) return Status::constraint;
            if (code == "40001" || code == "40P01") return Status::retryable;
            if (code == "57014" || code == "55P03") return Status::timeout;
            if (code.starts_with("08")) return Status::unavailable;
            return Status::internal;
        }

        void complete(Database::Completion& done, Status status) {
            try {
                done(status);
            } catch (...) {
                spdlog::error("Database completion callback failed");
            }
        }
    }

    Database::Database(const app::DatabaseConfig& config, std::size_t workers)
        : _config(config), _size(std::min(workers, config.pool_size)) {
        if (!_size || !config.queue_size || config.timeout.count() <= 0)
            throw std::invalid_argument("Invalid database executor limits");
    }

    Database::~Database() { disconnect(); }

    Database::Connection Database::open() const {
        std::unordered_map<std::string, std::string> options{
            {"host", _config.host}, {"port", std::to_string(_config.port)},
            {"user", _config.user}, {"password", _config.password},
            {"dbname", _config.name},
            {"connect_timeout", std::to_string(_config.connect_timeout.count())},
            {"options", "-c statement_timeout=" + std::to_string(_config.timeout.count())}
        };
        return std::make_unique<pqxx::connection>(options);
    }

    void Database::connect() {
        std::unique_lock lock(_mutex);
        if (_running) return;
        try {
            // Each worker owns an exclusive RAII lease for its whole lifetime.
            for (std::size_t i = 0; i < _size; ++i)
                _workers.emplace_back(&Database::serve, this, open());
            _running = true;
        } catch (...) {
            lock.unlock();
            disconnect();
            throw;
        }
    }

    void Database::disconnect() {
        {
            std::lock_guard lock(_mutex);
            _running = false;
        }
        _wake.notify_all();
        _workers.clear(); // join after draining accepted jobs
    }

    void Database::submit(Work work, Completion done) {
        Status rejection;
        {
            std::lock_guard lock(_mutex);
            if (_running && _queue.size() < _config.queue_size) {
                _queue.push_back({std::move(work), std::move(done),
                                  std::chrono::steady_clock::now() + _config.timeout});
                _wake.notify_one();
                return;
            }
            rejection = _running ? Status::overloaded : Status::unavailable;
        }
        complete(done, rejection);
    }

    void Database::serve(Connection lease) {
        for (;;) {
            std::unique_lock lock(_mutex);
            _wake.wait(lock, [this] { return !_running || !_queue.empty(); });
            if (_queue.empty()) return;
            Job job = std::move(_queue.front());
            _queue.pop_front();
            lock.unlock();
            complete(job.done, run(lease, job));
        }
    }

    Status Database::run(Connection& lease, Job& job) {
        try {
            if (std::chrono::steady_clock::now() >= job.deadline) return Status::timeout;
            if (!lease || !lease->is_open()) lease = open();
            Transaction tx(*lease);
            job.work(tx);
            tx._work.commit();
            return Status::ok;
        } catch (const pqxx::in_doubt_error&) {
            lease.reset();
            return Status::commit_unknown;
        } catch (const pqxx::broken_connection&) {
            lease.reset();
            return Status::unavailable;
        } catch (const pqxx::failure& e) {
            return classify(e.sqlstate());
        } catch (...) {
            return Status::internal;
        }
    }
}
