#include "simulation/controller.hpp"
#include "simulation/simulator.hpp"

#include "db/database.hpp"
#include "oms/market_queue.hpp"
#include "order_fixture.hpp"

#include <chrono>
#include <expected>
#include <future>
#include <memory>
#include <stop_token>
#include <thread>
#include <utility>
#include <variant>

#include <catch2/catch_test_macros.hpp>

using namespace exchange;
using namespace exchange::types;
using namespace exchange::test::orders;
using namespace exchange::simulation;
using database::Transaction;
using namespace std::chrono_literals;

namespace {
    constexpr MarketId botMarket{101};
    constexpr UserId maker{101};
    constexpr UserId taker{102};
    constexpr UserId unfunded{103};
    constexpr AssetId base{101};
    constexpr AssetId quote{102};

    Config configFor(BotConfig bot) {
        return {
            "test-bots",
            789,
            1ms,
            {{botMarket, price("100"), price("1"), quantity("0.001"), quantity("0.01"), 1, 0, 0}},
            {bot},
            {}
        };
    }

    void seedVenue(Fixture& fixture) {
        fixture.run([](Transaction& tx) {
            constexpr auto users = R"sql(
                INSERT INTO users (id, email, name, pwd_hash)
                VALUES (101, 'maker@simulation.test', 'Maker', 'hash'),
                    (102, 'taker@simulation.test', 'Taker', 'hash'),
                    (103, 'unfunded@simulation.test', 'Unfunded', 'hash')
            )sql";
            constexpr auto assets = R"sql(
                INSERT INTO assets (id, symbol, name, decimals)
                VALUES (101, 'SIMBASE', 'Simulation base', 8),
                    (102, 'SIMQUOTE', 'Simulation quote', 6)
            )sql";
            constexpr auto market = R"sql(
                INSERT INTO markets (
                    id, base_asset_id, quote_asset_id, tick_size, quantity_step, min_quantity, status
                )
                VALUES (101, 101, 102, 1, 0.001, 0.01, 'ACTIVE')
            )sql";
            constexpr auto systemAccounts = R"sql(
                INSERT INTO accounts (asset_id, account_type, balance)
                VALUES (101, 'SYSTEM', 1), (102, 'SYSTEM', 100)
            )sql";
            tx.exec(users);
            tx.exec(assets);
            tx.exec(market);
            tx.exec(systemAccounts);
            return true;
        });
    }

    oms::Order placed(const StepResult& step) {
        const auto& response = std::get<oms::PlacementResult>(step.outcome);
        REQUIRE(response);
        REQUIRE(*response);
        return response->value();
    }
}

TEST_CASE(
    "Simulation funds bots once, posts a trade and cancels through the live OMS",
    "[integration][postgres][simulation]"
) {
    Fixture fixture;
    seedVenue(fixture);
    database::Database db(fixture.scopedConfig(), 2);
    db.connect();
    oms::MarketQueue queue(8, 5s);

    auto makerConfig = configFor({maker, botMarket, Strategy::LiquidityProvider, 0, 10000});
    makerConfig.markets[0].minimumQuantity = quantity("0.02");
    makerConfig.funds.push_back({maker, base, budget("0.02")});
    auto takerConfig = configFor({taker, botMarket, Strategy::RandomTaker, 10000, 0});
    takerConfig.funds.push_back({taker, quote, budget("10")});

    Simulator provider(db, queue, std::move(makerConfig));
    Simulator marketTaker(db, queue, std::move(takerConfig));
    Simulator empty(db, queue, configFor({unfunded, botMarket, Strategy::RandomTaker, 10000, 0}));

    provider.prepare();
    provider.prepare();
    marketTaker.prepare();
    empty.prepare();

    const auto ask = placed(provider.step());
    CHECK(ask.progress.status == OrderStatus::Open);
    CHECK_FALSE(ask.progress.matchingPending);
    CHECK(ask.price == price("101"));

    const auto rejectedStep = empty.step();
    const auto& rejected = std::get<oms::PlacementResult>(rejectedStep.outcome);
    REQUIRE(rejected);
    REQUIRE_FALSE(*rejected);
    CHECK(rejected->error() == oms::PlacementError::InsufficientFunds);

    std::stop_source stop;
    std::size_t steps = 0;
    marketTaker.run(stop.get_token(), [&](const StepResult& step) {
        ++steps;
        CHECK(placed(step).progress.status == OrderStatus::Filled);
        stop.request_stop();
    });
    CHECK(steps == 1);

    const auto cancelStep = provider.step();
    REQUIRE(cancelStep.cancellation == ask.id);
    const auto& canceled = std::get<CancelResult>(cancelStep.outcome);
    REQUIRE(canceled);
    REQUIRE(*canceled);
    CHECK(canceled->value().progress.status == OrderStatus::Canceled);
    CHECK(canceled->value().progress.filledQuantity == quantity("0.01"));

    CHECK(fixture.run([](Transaction& tx) {
        constexpr auto verify = R"sql(
            SELECT
                (SELECT COUNT(*) FROM fund_transfers) = 2 AND
                (SELECT COUNT(*) FROM trades WHERE market_id = 101 AND price = 101
                    AND quantity = 0.01) = 1 AND
                (SELECT COUNT(*) FROM orders WHERE market_id = 101) = 2 AND
                NOT EXISTS (SELECT FROM reservations WHERE status = 'ACTIVE') AND
                (SELECT balance FROM accounts WHERE user_id = 102 AND asset_id = 102) = 8.99
        )sql";
        return tx.exec(verify).one_row()[0].as<bool>();
    }));
    queue.stop();
}

TEST_CASE(
    "Stopping drains the accepted bot order and restart requires explicit resume",
    "[integration][postgres][simulation]"
) {
    Fixture fixture;
    seedVenue(fixture);
    fixture.run([](Transaction& tx) {
        constexpr auto market =
            "INSERT INTO simulation_markets (market_id, reference_price) VALUES (101, 100)";
        constexpr auto bot = R"sql(
            INSERT INTO simulation_bots (user_id, market_id, strategy, buy_weight)
            VALUES (101, 101, 'MAKER', 0)
        )sql";
        constexpr auto account = R"sql(
            INSERT INTO accounts (user_id, asset_id, account_type, balance)
            VALUES (101, 101, 'USER', 1)
        )sql";
        constexpr auto interval = "UPDATE simulation_control SET interval_ms = 100";
        tx.exec(market);
        tx.exec(bot);
        tx.exec(account);
        tx.exec(interval);
        return true;
    });
    const auto config = fixture.scopedConfig();
    database::Database db(config, 2);
    db.connect();
    oms::MarketQueue queue(8, 5s);
    const auto submit = [](Controller& controller, Command command) {
        auto reply = std::make_shared<std::promise<std::expected<State, Error>>>();
        auto future = reply->get_future();
        controller.submit(command, [reply](auto result) { reply->set_value(result); });
        return future;
    };
    const auto orders = [&] {
        return fixture.run([](Transaction& tx) {
            constexpr auto count = "SELECT COUNT(*) FROM orders WHERE user_id = 101";
            return tx.exec(count).one_row()[0].as<int>();
        });
    };
    {
        Controller first(db, queue);
        first.initialize();
        REQUIRE(submit(first, Command::Start).get().value() == State::Running);
        first.shutdown();
    }
    Controller restarted(db, queue);
    restarted.initialize();
    REQUIRE(submit(restarted, Command::State).get().value() == State::Paused);
    const auto before = orders();
    std::this_thread::sleep_for(250ms);
    REQUIRE(orders() == before);

    pqxx::connection connection(config.connection_string);
    pqxx::work blocker(connection);
    const auto lock = "SELECT id FROM " + blocker.quote_name(config.schema) +
                      ".accounts WHERE user_id = 101 FOR UPDATE";
    blocker.exec(lock).one_row();
    REQUIRE(submit(restarted, Command::Resume).get().value() == State::Running);
    constexpr auto pid = "SELECT pg_backend_pid()";
    REQUIRE(fixture.waitsFor(blocker.exec(pid).one_row()[0].as<int>()));
    auto stopped = submit(restarted, Command::Stop);
    CHECK(stopped.wait_for(50ms) == std::future_status::timeout);
    blocker.commit();
    REQUIRE(stopped.get().value() == State::Stopped);
    CHECK(orders() == before + 1);
    std::this_thread::sleep_for(250ms);
    CHECK(orders() == before + 1);
}
