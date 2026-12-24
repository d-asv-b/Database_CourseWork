#pragma once

#include "db/database.hpp"
#include "domain/id.hpp"
#include "matching/order_book.hpp"

#include <chrono>
#include <cstddef>
#include <expected>
#include <functional>
#include <memory>
#include <optional>
#include <thread>
#include <type_traits>
#include <utility>

namespace exchange::oms {
    class MarketQueue {
        public:
            // Start быстро запускает первый шаг. Finish вызывается один раз после всей команды.
            // CommitUnknown останавливает рынок до восстановления.
            using Start = std::function<void(database::Completion finish)>;

            MarketQueue(std::size_t capacity, std::chrono::milliseconds waitTimeout);
            ~MarketQueue();

            void submit(types::MarketId market, Start start, database::Completion done);
            // Стакан доступен исключительно текущей команде рынка до вызова finish.
            using BookSlot = std::shared_ptr<std::optional<matching::OrderBook>>;
            using BookStart = std::function<void(BookSlot, database::Completion)>;
            void submitWithBook(types::MarketId market, BookStart start, database::Completion done);

            // Вызывается управляющим потоком до остановки Database.
            void stop();

            // Для команды из одной транзакции возвращаем значение после COMMIT.
            template <typename Query, typename Done>
            void query(database::Database& db, types::MarketId market, Query work, Done done) {
                using Value = std::invoke_result_t<Query&, database::Transaction&>;
                using Result = std::expected<Value, database::Status>;
                auto value = std::make_shared<std::optional<Value>>();
                submit(
                    market,
                    [&db, work = std::move(work), value](database::Completion finish) mutable {
                        db.query(
                            std::move(work),
                            [value, finish = std::move(finish)](Result result) {
                                if (!result) {
                                    finish(result.error());
                                }
                                else {
                                    value->emplace(std::move(*result));
                                    finish(database::Status::OK);
                                }
                            }
                        );
                    },
                    [value, done = std::move(done)](database::Status status) mutable {
                        if (status == database::Status::OK) {
                            done(Result{std::move(value->value())});
                        }
                        else {
                            done(Result{std::unexpected(status)});
                        }
                    }
                );
            }

        private:
            struct State;
            std::shared_ptr<State> _state;
            std::jthread _dispatcher;
    };
}
