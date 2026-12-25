#pragma once

#include "../app/config.hpp"
#include "status.hpp"

#include <condition_variable>
#include <deque>
#include <expected>
#include <functional>
#include <memory>
#include <mutex>
#include <optional>
#include <string>
#include <thread>
#include <type_traits>
#include <utility>
#include <vector>

#include <pqxx/pqxx>

namespace exchange::database {
    class WriterLease;

    enum class TransactionMode {
        Write,
        ReadOnly
    };

    // В рамках одной задачи все репозитории работают с одной и той же транзакцией.
    class Transaction {
        private:
            friend class Database;
            pqxx::dbtransaction& _work;
            explicit Transaction(pqxx::dbtransaction& work) : _work(work) {}

        public:
            // Для массивов libpqxx использует кодировку соединения при сериализации.
            template <typename... Args> pqxx::params bind(Args&&... args) const {
                return pqxx::params{_work.conn(), std::forward<Args>(args)...};
            }

            pqxx::result exec(
                pqxx::zview sql,
                const pqxx::params& params = {}
            ) {
                return _work.exec(sql, params);
            }
    };

    using Work = std::function<void(Transaction&)>;

    class Database {
        private:
            using Connection = std::unique_ptr<pqxx::connection>;

            struct Job {
                Work work;
                Completion done;
                std::chrono::steady_clock::time_point deadline;
                std::string correlation;
                TransactionMode mode;
            };

            app::DatabaseConfig _config;
            std::size_t _size;
            WriterLease* _writer;
            std::mutex _mutex;
            std::condition_variable _wake;
            bool _running = false;
            std::deque<Job> _queue;
            std::vector<std::jthread> _workers;

            void serve(Connection lease);
            Status run(Connection& lease, Job& job);
            Status execute(pqxx::dbtransaction& work, const Job& job);

        public:
            Database(
                const app::DatabaseConfig& config,
                std::size_t workers,
                WriterLease* writer = nullptr
            );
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
            void submit(Work work, Completion done, TransactionMode mode = TransactionMode::Write);

            // Передаём значение вызывающему коду только после успешного COMMIT.
            template <typename Query, typename Done>
            void query(Query work, Done done, TransactionMode mode = TransactionMode::Write) {
                using Value = std::invoke_result_t<Query&, Transaction&>;
                using Result = std::expected<Value, Status>;
                auto value = std::make_shared<std::optional<Value>>();

                submit(
                    [work = std::move(work), value](Transaction& tx) mutable {
                        value->emplace(work(tx));
                    },
                    [done = std::move(done), value](Status status) mutable {
                        if (status == Status::OK) {
                            done(Result{std::move(value->value())});
                        }
                        else {
                            done(Result{std::unexpected(status)});
                        }
                    },
                    mode
                );
            }

            template <typename Query, typename Done> void queryReadOnly(Query work, Done done) {
                query(std::move(work), std::move(done), TransactionMode::ReadOnly);
            }

            void check_ready(Completion done);
    };
}
