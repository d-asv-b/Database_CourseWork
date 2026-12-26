#include "account_block.hpp"

#include "db/database.hpp"
#include "db/domain_sql.hpp"
#include "db/order_repository.hpp"
#include "oms/market_queue.hpp"

#include <memory>
#include <stdexcept>
#include <utility>
#include <vector>

namespace exchange::oms {
    namespace {
        using namespace database;
        using namespace types;
        using Markets = std::vector<MarketId>;

        Markets affected(Transaction& tx, AccountBlock command) {
            constexpr auto query = R"sql(
                SELECT DISTINCT o.market_id
                FROM accounts AS a
                JOIN orders AS o ON o.user_id = a.user_id
                JOIN markets AS m ON m.id = o.market_id
                WHERE a.id = $1 AND a.user_id = $2
                  AND a.asset_id IN (m.base_asset_id, m.quote_asset_id)
                  AND o.status IN ('OPEN', 'PARTIALLY_FILLED')
                ORDER BY o.market_id
            )sql";
            Markets markets;
            for (const auto row : tx.exec(query, pqxx::params{command.account, command.owner})) {
                markets.push_back(row[0].as<MarketId>());
            }
            return markets;
        }

        void cancelOrders(Transaction& tx, AccountBlock command) {
            constexpr auto cancel = R"sql(
                WITH canceled AS (
                    UPDATE orders AS o SET status = 'CANCELED',
                        updated_at = GREATEST(clock_timestamp(), o.created_at, o.updated_at)
                    FROM accounts AS a, markets AS m
                    WHERE a.id = $1 AND a.user_id = $2 AND o.user_id = a.user_id
                      AND m.id = o.market_id AND a.asset_id IN (m.base_asset_id, m.quote_asset_id)
                      AND o.status IN ('OPEN', 'PARTIALLY_FILLED')
                    RETURNING o.id
                ), released AS (
                    UPDATE reservations SET remaining_amount = 0, status = 'RELEASED'
                    WHERE order_id IN (SELECT id FROM canceled) AND status = 'ACTIVE'
                    RETURNING order_id
                )
                SELECT (SELECT count(*) FROM canceled) = (SELECT count(*) FROM released)
            )sql";
            if (!tx.exec(cancel, pqxx::params{command.account, command.owner})
                     .one_row()[0]
                     .as<bool>()) {
                throw std::logic_error("Missing active reservation during account block");
            }
        }

        BlockResult update(Transaction& tx, AccountBlock command, const Markets& markets) {
            // Пока держим владельца, приём заявки на любом его рынке ждёт.
            constexpr auto guard = "SELECT id FROM users WHERE id = $1 FOR NO KEY UPDATE";
            tx.exec(guard, pqxx::params{command.owner});

            if (command.blocked) {
                // За время ожидания очередей мог появиться ордер на другом рынке.
                if (affected(tx, command) != markets) {
                    return BlockResult::Busy;
                }
                for (const auto market : markets) {
                    if (OrderRepository{}.findPending(tx, market)) {
                        return BlockResult::Busy;
                    }
                }
            }

            // Синхронизируемся с переводами и освобождением средств по обоим активам.
            constexpr auto lock = R"sql(
                SELECT id FROM accounts WHERE user_id = $1 ORDER BY id FOR UPDATE
            )sql";
            tx.exec(lock, pqxx::params{command.owner});

            constexpr auto change = R"sql(
                UPDATE accounts SET blocked = $3
                WHERE id = $1 AND user_id = $2 AND account_type = 'USER'
                RETURNING id
            )sql";
            const auto rows =
                tx.exec(change, pqxx::params{command.account, command.owner, command.blocked});
            if (rows.empty()) {
                return BlockResult::Missing;
            }

            if (!markets.empty()) {
                cancelOrders(tx, command);
            }
            return BlockResult::Updated;
        }

        // Захватываем очереди по возрастанию ID, не удерживая соединение с БД.
        // До фиксации всего изменения ни один из этих стаканов не выдаётся другой команде.
        struct Operation : std::enable_shared_from_this<Operation> {
                Database& db;
                MarketQueue& queue;
                AccountBlock command;
                Markets markets;
                BlockDone done;
                std::vector<MarketQueue::BookSlot> books;
                std::vector<Completion> releases;

                Operation(
                    Database& database,
                    MarketQueue& q,
                    AccountBlock input,
                    Markets ids,
                    BlockDone callback
                )
                    : db(database),
                      queue(q),
                      command(input),
                      markets(std::move(ids)),
                      done(std::move(callback)) {
                    books.reserve(markets.size());
                    releases.reserve(markets.size());
                }

                void complete(std::expected<BlockResult, Status> result) {
                    const bool changed = !result || *result == BlockResult::Updated;
                    if (changed) {
                        for (auto& book : books) {
                            book->reset();
                        }
                    }

                    const auto status = result ? Status::OK : result.error();
                    auto callbacks = std::move(releases);
                    for (auto& release : callbacks) {
                        release(status);
                    }
                    done(result);
                }

                void next() {
                    const auto self = shared_from_this();
                    if (books.size() == markets.size()) {
                        db.query(
                            [self](Transaction& tx) {
                                return update(tx, self->command, self->markets);
                            },
                            [self](auto result) { self->complete(std::move(result)); }
                        );
                        return;
                    }

                    const auto acquired = std::make_shared<bool>(false);
                    queue.submitWithBook(
                        markets[books.size()],
                        [self, acquired](MarketQueue::BookSlot book, Completion release) {
                            *acquired = true;
                            self->books.push_back(std::move(book));
                            self->releases.push_back(std::move(release));
                            self->next();
                        },
                        [self, acquired](Status status) {
                            if (!*acquired) {
                                self->complete(std::unexpected(status));
                            }
                        }
                    );
                }
        };
    }

    void setAccountBlock(
        database::Database& db,
        MarketQueue& queue,
        AccountBlock command,
        BlockDone done
    ) {
        db.query(
            [command](Transaction& tx) {
                return command.blocked ? affected(tx, command) : Markets{};
            },
            [&db, &queue, command, done = std::move(done)](auto result) mutable {
                if (!result) {
                    done(std::unexpected(result.error()));
                    return;
                }
                std::make_shared<Operation>(db, queue, command, std::move(*result), std::move(done))
                    ->next();
            }
        );
    }
}
