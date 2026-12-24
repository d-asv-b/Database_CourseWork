#include "cancellation.hpp"

#include "app/metrics.hpp"

#include "db/database.hpp"
#include "db/ledger_repository.hpp"
#include "db/order_repository.hpp"
#include "db/reservation_repository.hpp"
#include "oms/market_queue.hpp"

#include <stdexcept>
#include <utility>

namespace exchange::oms {
    using namespace database;

    void releaseRemainder(Transaction& tx, types::OrderId order) {
        const auto reserve = ReservationRepository::readForOrder(tx, order);
        if (!LedgerRepository::lockAccount(tx, reserve.account)) {
            throw std::logic_error("Reservation account is missing");
        }

        (void)ReservationRepository::release(tx, ReservationRepository::lock(tx, order));
    }

    void cancelOrder(
        Database& db,
        MarketQueue& queue,
        types::OrderId id,
        types::UserId owner,
        std::function<void(std::expected<Cancellation, Status>)> done
    ) {
        // До очереди определяем только маршрут. Состояние и владельца проверяем под блокировкой.
        done = [started = metrics::Clock::now(),
                callback = std::move(done)](std::expected<Cancellation, Status> result) {
            auto outcome = metrics::Outcome::Success;
            if (!result) {
                outcome = metrics::outcome(result.error());
            }
            else if (!*result) {
                outcome = metrics::Outcome::Rejected;
            }
            metrics::observe(
                metrics::Stage::Cancellation,
                metrics::Clock::now() - started,
                outcome
            );
            callback(std::move(result));
        };
        db.query(
            [id](Transaction& tx) { return OrderRepository{}.find(tx, id); },
            [&db, &queue, id, owner, done = std::move(done)](auto found) mutable {
                if (!found) {
                    done(std::unexpected(found.error()));
                    return;
                }
                if (!*found) {
                    done(Cancellation{std::unexpected(CancelError::NotFound)});
                    return;
                }
                const auto market = found->value().marketId;
                queue.queryWithBook(
                    db,
                    market,
                    [market, id, owner](Transaction& tx) -> Cancellation {
                        const OrderRepository orders;
                        auto canceled = orders.cancel(tx, market, id, owner);
                        if (canceled) {
                            releaseRemainder(tx, id);
                        }
                        return canceled;
                    },
                    [](MarketQueue::BookSlot book, const Cancellation& canceled) {
                        if (canceled && *book) {
                            book->value().cancel(canceled->id);
                        }
                    },
                    std::move(done)
                );
            }
        );
    }
}
