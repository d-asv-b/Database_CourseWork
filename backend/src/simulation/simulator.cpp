#include "simulator.hpp"

#include "db/database.hpp"
#include "db/domain_sql.hpp"
#include "db/order_repository.hpp"
#include "domain/value.hpp"
#include "transfers/transfer_service.hpp"

#include <algorithm>
#include <condition_variable>
#include <future>
#include <memory>
#include <mutex>
#include <optional>
#include <stdexcept>
#include <string>
#include <utility>
#include <vector>

#include <spdlog/spdlog.h>

namespace exchange::simulation {
    namespace {
        using namespace types;
        using database::Status;
        using database::Transaction;

        template <typename Result, typename Submit> Result awaitResult(Submit submit) {
            auto result = std::make_shared<std::promise<Result>>();
            auto future = result->get_future();
            submit([result](Result value) { result->set_value(std::move(value)); });
            return future.get();
        }

        bool validateVenue(Transaction& tx, const Config& config) {
            const database::OrderRepository orders;
            auto markets = config.markets;
            std::ranges::sort(markets, {}, &MarketConfig::market);
            for (const auto& market : markets) {
                const auto current = orders.lockMarket(tx, market.market);
                if (current.status != MarketStatus::Active) {
                    return false;
                }

                try {
                    current.rules.validatePrice(market.tick);
                    current.rules.validatePrice(market.referencePrice);
                    current.rules.validateFillQuantity(market.quantityStep);
                    current.rules.validateOrderQuantity(market.minimumQuantity);
                }
                catch (const std::invalid_argument&) {
                    return false;
                }
            }

            constexpr auto isActiveUser =
                "SELECT EXISTS (SELECT FROM users WHERE id = $1 AND status = 'ACTIVE')";
            for (const auto& bot : config.bots) {
                const auto found = tx.exec(isActiveUser, pqxx::params{bot.user});
                if (!found.one_row()[0].as<bool>()) {
                    return false;
                }
            }

            return true;
        }

        std::vector<OrderId> cancellationCandidates(Transaction& tx, const oms::PlaceOrder& order) {
            constexpr auto query = R"sql(
                SELECT id FROM orders
                WHERE user_id = $1 AND market_id = $2 AND order_type = 'LIMIT'
                    AND status IN ('OPEN', 'PARTIALLY_FILLED') AND NOT matching_pending
                ORDER BY id
            )sql";
            std::vector<OrderId> ids;
            for (const auto& row : tx.exec(query, pqxx::params{order.userId, order.marketId})) {
                ids.push_back(row[0].as<OrderId>());
            }
            return ids;
        }
    }

    Simulator::Simulator(database::Database& db, oms::MarketQueue& queue, Config config)
        : _db(db), _queue(queue), _generator(std::move(config)) {}

    void Simulator::prepare() {
        _prepared = false;
        const auto& config = _generator.config();
        const auto key = "sim:" + config.runKey;
        if (config.runKey.empty() || !transfers::validRequestKey(key)) {
            throw std::invalid_argument("Invalid simulation run key");
        }

        const auto valid = awaitResult<std::expected<bool, Status>>([&](auto done) {
            _db.query(
                [&config](Transaction& tx) { return validateVenue(tx, config); },
                std::move(done)
            );
        });
        if (!valid) {
            throw std::runtime_error("Could not validate simulation settings");
        }
        if (!*valid) {
            throw std::invalid_argument(
                "Simulation market or bot configuration does not match the database"
            );
        }

        // Один перевод на транзакцию. C06 соблюдает порядок блокировок счетов.
        using FundingResult =
            std::expected<std::expected<transfers::Transfer, transfers::Error>, Status>;
        for (const auto& funds : config.funds) {
            const transfers::Command
                command{funds.asset, TransferDirection::Deposit, funds.amount, key};
            const auto response = awaitResult<FundingResult>([&](auto done) {
                _db.query(
                    [owner = funds.user, command](Transaction& tx) {
                        return transfers::TransferService::execute(tx, owner, command);
                    },
                    std::move(done)
                );
            });
            if (!response || !*response) {
                spdlog::error(
                    "Simulation deposit failed for user {} and asset {}",
                    funds.user.value(),
                    funds.asset.value()
                );
                throw std::runtime_error("Simulation funding failed");
            }
            if (response->value().status != TransferStatus::Completed) {
                throw std::runtime_error("Simulation deposit was rejected");
            }
        }
        _prepared = true;
    }

    StepResult Simulator::step(std::optional<types::Price> reference) {
        if (!_prepared) {
            throw std::logic_error("Simulation must be prepared before generating activity");
        }
        auto intent = _generator.next(reference);
        if (intent.tryCancel) {
            using Candidates = std::expected<std::vector<OrderId>, Status>;
            const auto candidates = awaitResult<Candidates>([&](auto done) {
                _db.query(
                    [order = intent.placement](Transaction& tx) {
                        return cancellationCandidates(tx, order);
                    },
                    std::move(done)
                );
            });
            if (!candidates) {
                return {std::move(intent), {}, CancelResult{std::unexpected(candidates.error())}};
            }

            if (!candidates->empty()) {
                const auto id = (*candidates)[_generator.choose(candidates->size())];
                auto canceled = awaitResult<CancelResult>([&](auto done) {
                    oms::cancelOrder(_db, _queue, id, intent.placement.userId, std::move(done));
                });
                return {std::move(intent), id, std::move(canceled)};
            }
        }

        auto placed = awaitResult<oms::PlacementResult>([&](auto done) {
            oms::placeOrder(_db, _queue, intent.placement, std::move(done));
        });
        return {std::move(intent), {}, std::move(placed)};
    }

    void Simulator::run(std::stop_token stop, const Observer& observe) {
        std::mutex mutex;
        std::condition_variable_any wake;
        while (!stop.stop_requested()) {
            const auto result = step();
            observe(result);
            // При техническом сбое останавливаем контрольный поток. Бизнес-отказы штатны.
            const bool failed =
                std::visit([](const auto& outcome) { return !outcome; }, result.outcome);
            if (failed) {
                return;
            }

            std::unique_lock lock(mutex);
            wake.wait_for(lock, stop, _generator.config().interval, [] { return false; });
        }
    }
}
