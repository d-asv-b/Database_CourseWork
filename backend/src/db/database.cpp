#include "database.hpp"

#include "db/connection.hpp"
#include "db/writer_lease.hpp"

#include <chrono>
#include <algorithm>
#include <unordered_map>

#include <spdlog/spdlog.h>

namespace exchange::database {
    namespace {
        Status classify(std::string_view code) {
            if (code == "23505") {
                return Status::Conflict;
            }

            if (code.starts_with("23")) {
                return Status::Constraint;
            }

            if (code == "40001" || code == "40P01") {
                return Status::Retryable;
            }

            if (code == "57014" || code == "55P03") {
                return Status::Timeout;
            }

            if (code.starts_with("08")) {
                return Status::Unavailable;
            }

            return Status::Internal;
        }

        void complete(Completion& done, Status status) {
            try {
                done(status);
            }
            catch (...) {
                spdlog::error("Database completion callback failed");
            }
        }
    }

    Database::Database(const app::DatabaseConfig& config, std::size_t workers, WriterLease* writer)
        : _config(config), _size(std::min(workers, config.pool_size)), _writer(writer) {
        if (
            !_size ||
            !config.queue_size ||
            config.timeout.count() <= 0
        ) {
            throw std::invalid_argument("Invalid database executor limits");
        }
    }

    Database::~Database() { disconnect(); }

    std::unique_ptr<pqxx::connection> openConnection(const app::DatabaseConfig& config) {
        if (!config.connection_string.empty()) {
            auto connection = std::make_unique<pqxx::connection>(config.connection_string);
            pqxx::nontransaction setup(*connection);
            setup.exec("SET statement_timeout = " + std::to_string(config.timeout.count()));
            if (!config.schema.empty()) {
                setup.exec("SET search_path TO " + setup.quote_name(config.schema));
            }
            return connection;
        }

        std::unordered_map<std::string, std::string> options{
            {"host", config.host},
            {"port", std::to_string(config.port)},
            {"user", config.user},
            {"password", config.password},
            {"dbname", config.name},
            {"connect_timeout", std::to_string(config.connect_timeout.count())},
            {"options", "-c statement_timeout=" + std::to_string(config.timeout.count())}
        };

        return std::make_unique<pqxx::connection>(options);
    }

    void Database::connect() {
        std::unique_lock lock(_mutex);

        if (_running) {
            return;
        }

        try {
            // У каждого рабочего потока своё соединение с PostgreSQL.
            for (std::size_t i = 0; i < _size; ++i) {
                _workers.emplace_back(&Database::serve, this, openConnection(_config));
            }

            _running = true;
        }
        catch (...) {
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

        // Ждём, пока рабочие потоки обработают принятые задачи и завершатся.
        _workers.clear();
    }

    void Database::submit(Work work, Completion done) {
        Status rejection;

        {
            std::lock_guard lock(_mutex);

            const bool available = _running && (!_writer || _writer->active());
            if (available && _queue.size() < _config.queue_size) {
                _queue.push_back(
                    {
                        std::move(work),
                        std::move(done),
                        std::chrono::steady_clock::now() + _config.timeout
                    }
                );

                _wake.notify_one();

                return;
            }

            rejection = available ? Status::Overloaded : Status::Unavailable;
        }

        complete(done, rejection);
    }

    void Database::serve(Connection lease) {
        for (;;) {
            std::unique_lock lock(_mutex);

            _wake.wait(
                lock,
                [this]() {
                    return !_running || !_queue.empty();
                }
            );

            if (_queue.empty()) {
                return;
            }

            Job job = std::move(_queue.front());
            _queue.pop_front();

            lock.unlock();

            complete(job.done, run(lease, job));
        }
    }

    Status Database::run(Connection& lease, Job& job) {
        try {
            if (std::chrono::steady_clock::now() >= job.deadline) {
                return Status::Timeout;
            }

            if (!lease || !lease->is_open()) {
                lease = openConnection(_config);
            }

            Transaction tx(*lease);
            if (_writer && !_writer->fence(tx)) {
                return Status::Unavailable;
            }
            job.work(tx);
            if (_writer && !_writer->active()) {
                return Status::Unavailable;
            }
            tx._work.commit();

            return Status::OK;
        }
        catch (const pqxx::in_doubt_error&) {
            lease.reset();
            return Status::CommitUnknown;
        }
        catch (const pqxx::broken_connection&) {
            lease.reset();
            return Status::Unavailable;
        }
        catch (const pqxx::failure& e) {
            return classify(e.sqlstate());
        }
        catch (const std::exception& e) {
            spdlog::error("Database operation failed: {}", e.what());
            return Status::Internal;
        }
        catch (...) {
            spdlog::error("Unknown database operation error");
            return Status::Internal;
        }
    }

    void Database::check_ready(Completion done) {
        submit(
            [](Transaction& trx) {
                trx.exec("SELECT 1;");
            },
            std::move(done)
        );
    }
}
