#include "writer_lease.hpp"

#include "db/connection.hpp"
#include "db/database.hpp"

#include <chrono>
#include <condition_variable>
#include <mutex>
#include <stdexcept>
#include <utility>

#include <spdlog/spdlog.h>

namespace exchange::database {
    namespace {
        // Два разных ключа в пространстве двух int4 PostgreSQL, общие для всех процессов.
        constexpr int exchangeKey = 480005;
        constexpr int ownerKey = 1;
        constexpr int fenceKey = 2;

        constexpr auto ownsLock = R"sql(
            SELECT EXISTS (
                SELECT 1
                FROM pg_locks l
                JOIN pg_stat_activity a ON a.pid = l.pid
                WHERE l.locktype = 'advisory' AND l.mode = 'ExclusiveLock' AND l.granted
                    AND l.database = (SELECT oid FROM pg_database WHERE datname = current_database())
                    AND l.classid = $1 AND l.objid = $2 AND l.objsubid = 2
                    AND l.pid = $3 AND EXTRACT(EPOCH FROM a.backend_start)::text = $4
            )
        )sql";
    }

    WriterLease::WriterLease(const app::DatabaseConfig& config) : _config(config) {}

    void WriterLease::acquire() {
        if (_monitor.joinable()) {
            throw std::logic_error("Writer lease acquisition may only run once");
        }
        auto connection = openConnection(_config);
        {
            pqxx::work tx(*connection);
            const auto held = tx.exec(
                                    "SELECT pg_try_advisory_lock($1::int, $2::int)",
                                    pqxx::params{exchangeKey, ownerKey}
            )
                                  .one_row_ref()[0]
                                  .as<bool>();
            if (!held) {
                throw std::runtime_error("Another backend holds the writer lease");
            }
            // Ждём только транзакции, которые уже прошли проверку владения прежнего процесса.
            tx.exec(
                "SELECT pg_advisory_xact_lock($1::int, $2::int)",
                pqxx::params{exchangeKey, fenceKey}
            );
            const auto identity = tx.exec(
                                        "SELECT pid, EXTRACT(EPOCH FROM backend_start)::text "
                                        "FROM pg_stat_activity WHERE pid = pg_backend_pid()"
            )
                                      .one_row();
            _pid = identity[0].as<int>();
            _backendStart = identity[1].as<std::string>();
            tx.commit();
        }

        _active = true;
        try {
            _monitor = std::jthread([this,
                                     connection = std::move(connection)](std::stop_token stop) {
                std::mutex mutex;
                std::condition_variable_any wake;
                std::unique_lock lock(mutex);
                while (!stop.stop_requested() && active()) {
                    wake.wait_for(lock, stop, std::chrono::milliseconds(250), [] { return false; });
                    if (stop.stop_requested()) {
                        return;
                    }
                    try {
                        pqxx::nontransaction check(*connection);
                        if (check
                                .exec(
                                    ownsLock,
                                    pqxx::params{exchangeKey, ownerKey, _pid, _backendStart}
                                )
                                .one_row_ref()[0]
                                .as<bool>()) {
                            continue;
                        }
                    }
                    catch (const pqxx::failure&) {
                        // Ошибка проверки лишает процесс права отдавать новые задачи.
                    }
                    markLost();
                }
            });
        }
        catch (...) {
            _active = false;
            throw;
        }
    }

    bool WriterLease::active() const noexcept {
        return _active.load();
    }

    void WriterLease::markLost() {
        if (_active.exchange(false)) {
            spdlog::error(
                "Database writer lease lost. Restart and reconcile persisted market state."
            );
        }
    }

    bool WriterLease::fence(Transaction& tx) {
        if (!active()) {
            return false;
        }
        tx.exec(
            "SELECT pg_advisory_xact_lock_shared($1::int, $2::int)",
            pqxx::params{exchangeKey, fenceKey}
        );
        const bool held =
            tx.exec(ownsLock, pqxx::params{exchangeKey, ownerKey, _pid, _backendStart})
                .one_row_ref()[0]
                .as<bool>();
        if (!held) {
            markLost();
        }
        return held && active();
    }
}
