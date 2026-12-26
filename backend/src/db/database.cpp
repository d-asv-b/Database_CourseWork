#include "database.hpp"

#include "app/metrics.hpp"

#include "db/connection.hpp"
#include "db/writer_lease.hpp"

#include <chrono>
#include <algorithm>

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
                spdlog::error(
                    "Database completion callback failed correlation_id={}",
                    metrics::correlationId()
                );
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

            metrics::poolCapacity(_size, true);
            _running = true;
        }
        catch (...) {
            lock.unlock();
            disconnect();

            throw;
        }
    }

    void Database::disconnect() {
        bool connected;
        {
            std::lock_guard lock(_mutex);
            connected = _running;
            _running = false;
        }

        _wake.notify_all();

        // Ждём, пока рабочие потоки обработают принятые задачи и завершатся.
        _workers.clear();
        if (connected) {
            metrics::poolCapacity(_size, false);
        }
    }

    void Database::submit(Work work, Completion done, TransactionMode mode) {
        Status rejection;

        {
            std::lock_guard lock(_mutex);

            const bool available = _running && (!_writer || _writer->active());
            if (available && _queue.size() < _config.queue_size) {
                _queue.push_back(
                    {std::move(work),
                     std::move(done),
                     std::chrono::steady_clock::now() + _config.timeout,
                     metrics::correlationId(),
                     mode}
                );

                _wake.notify_one();

                return;
            }

            rejection = available ? Status::Overloaded : Status::Unavailable;
        }

        metrics::observe(
            metrics::Stage::DatabaseWait,
            metrics::Clock::duration::zero(),
            metrics::outcome(rejection)
        );
        spdlog::warn(
            "db_submission status={} correlation_id={}",
            metrics::statusName(rejection),
            metrics::correlationId()
        );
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

            metrics::Trace trace(std::move(job.correlation));
            metrics::workerBusy(true);
            const auto started = metrics::Clock::now();
            const auto wait = started - (job.deadline - _config.timeout);
            const auto status = run(lease, job);
            const auto elapsed = metrics::Clock::now() - started;
            metrics::workerBusy(false);
            const auto outcome = metrics::outcome(status);
            metrics::observe(
                metrics::Stage::DatabaseWait,
                wait,
                started >= job.deadline ? metrics::Outcome::Error : metrics::Outcome::Success
            );
            metrics::observe(metrics::Stage::Transaction, elapsed, outcome);
            if (status != Status::OK) {
                spdlog::error(
                    "transaction status={} wait_ms={:.3f} duration_ms={:.3f} correlation_id={}",
                    metrics::statusName(status),
                    std::chrono::duration<double, std::milli>(wait).count(),
                    std::chrono::duration<double, std::milli>(elapsed).count(),
                    metrics::correlationId()
                );
            }
            complete(job.done, status);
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

            if (job.mode == TransactionMode::ReadOnly) {
                pqxx::read_transaction reader(*lease);
                return execute(reader, job);
            }

            pqxx::work writer(*lease);
            return execute(writer, job);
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
        catch (...) {
            return Status::Internal;
        }
    }

    Status Database::execute(pqxx::dbtransaction& work, const Job& job) {
        Transaction tx(work);
        const bool fenceRequired = _writer && job.mode == TransactionMode::Write;
        if (fenceRequired) {
            const auto started = metrics::Clock::now();
            const bool held = _writer->fence(tx);
            const auto outcome = held ? metrics::Outcome::Success : metrics::Outcome::Error;
            metrics::observe(metrics::Stage::WriterFence, metrics::Clock::now() - started, outcome);
            if (!held) {
                return Status::Unavailable;
            }
        }
        job.work(tx);
        if (_writer && !_writer->active()) {
            return Status::Unavailable;
        }
        const auto committing = metrics::Clock::now();
        tx._work.commit();
        metrics::observe(metrics::Stage::TransactionCommit, metrics::Clock::now() - committing);

        return Status::OK;
    }

    void Database::check_ready(Completion done) {
        submit(
            [](Transaction& trx) {
                constexpr auto query = "SELECT 1";
                trx.exec(query);
            },
            std::move(done)
        );
    }
}
