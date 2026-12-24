#include "order_fixture.hpp"

#include "oms/admission.hpp"
#include "oms/cancellation.hpp"
#include "oms/market_queue.hpp"
#include "oms/placement.hpp"
#include "oms/recovery.hpp"
#include "transfers/transfer_service.hpp"

#include <chrono>
#include <expected>
#include <fstream>
#include <future>
#include <iomanip>
#include <iterator>
#include <memory>
#include <stdexcept>
#include <string>
#include <thread>
#include <utility>

#include <catch2/catch_test_macros.hpp>
#include <catch2/generators/catch_generators.hpp>
#include <pqxx/pqxx>

namespace {
    using namespace exchange;
    using namespace exchange::types;
    using namespace exchange::test::orders;
    using namespace std::chrono_literals;
    using database::Status;
    using database::Transaction;

    void initialize(Fixture& fixture) {
        std::ifstream stream(std::string(MIGRATIONS_DIR) + "/../../tests/reconcile.sql");
        REQUIRE(stream.is_open());
        const std::string reconciliation(std::istreambuf_iterator<char>{stream}, {});

        const auto config = fixture.scopedConfig();
        pqxx::connection connection(config.connection_string);
        pqxx::work tx(connection);

        const auto scope = "SET LOCAL search_path TO " + tx.quote_name(config.schema);
        tx.exec(scope);

        constexpr auto setup = R"sql(
            INSERT INTO assets VALUES (4, 'USD', 'Dollar', 6);
            UPDATE markets SET quote_asset_id = 4 WHERE id = -1;
            UPDATE accounts SET asset_id = 4 WHERE id = -1;
            INSERT INTO accounts VALUES (-3, NULL, 4, 'SYSTEM', 0);
        )sql";
        tx.exec(setup);
        tx.exec(reconciliation);
        tx.commit();
    }

    std::string violations(Fixture& fixture) {
        return fixture.run([](Transaction& tx) {
            constexpr auto query = R"sql(
                SELECT COALESCE(STRING_AGG(violation || ':' || id, ', ' ORDER BY violation, id), '')
                FROM reconciliation_errors
            )sql";
            return tx.exec(query).one_row()[0].as<std::string>();
        });
    }

    auto withdraw(Transaction& tx) {
        return transfers::TransferService::execute(
            tx,
            buyer,
            {AssetId{4}, TransferDirection::Withdraw, budget("0.15"), "withdraw-all"}
        );
    }

    auto place(database::Database& db, oms::MarketQueue& queue, oms::PlaceOrder order) {
        auto done = std::make_shared<std::promise<oms::PlacementResult>>();
        auto future = done->get_future();
        oms::placeOrder(db, queue, order, [done](auto result) {
            done->set_value(std::move(result));
        });
        return future;
    }

    // Обе транзакции должны дойти до блокировки до того, как разрешим списание.
    bool waitForContenders(pqxx::work& blocker, int expected) {
        constexpr auto waiting = R"sql(
            WITH RECURSIVE blocked(pid) AS (
                SELECT pg_backend_pid()
                UNION
                SELECT a.pid FROM pg_stat_activity AS a
                JOIN blocked AS b ON b.pid = ANY(pg_blocking_pids(a.pid))
                WHERE a.datname = current_database() AND a.wait_event_type = 'Lock'
            )
            SELECT COUNT(*) - 1 FROM blocked
        )sql";

        const auto deadline = std::chrono::steady_clock::now() + 3s;

        do {
            constexpr auto refresh = "SELECT pg_stat_clear_snapshot()";
            blocker.exec(refresh);
            if (blocker.exec(waiting).one_row()[0].as<int>() >= expected) {
                return true;
            }
            std::this_thread::sleep_for(5ms);
        }
        while (std::chrono::steady_clock::now() < deadline);
        return false;
    }

    void removeSettlement(Fixture& fixture) {
        fixture.run([](Transaction& tx) {
            constexpr auto removeEntries = "DELETE FROM ledger_entries";
            constexpr auto removeTransactions = "DELETE FROM ledger_transactions";
            tx.exec(removeEntries);
            tx.exec(removeTransactions);
            return true;
        });
    }

    struct RaceResult {
            bool concurrent;
            std::expected<transfers::Transfer, transfers::Error> transfer;
            oms::PlacementResult placed;
    };

    RaceResult runWithdrawalRace(Fixture& fixture, bool orderFirst) {
        const auto config = fixture.scopedConfig();
        database::Database db(config, 2);
        db.connect();
        oms::MarketQueue queue(4, 5s);
        pqxx::connection connection(config.connection_string);
        pqxx::work blocker(connection);
        const auto lock = "SELECT id FROM " + blocker.quote_name(config.schema) +
                          ".accounts WHERE id = -1 FOR UPDATE";
        blocker.exec(lock).one_row();

        auto bid = limit(buyer);
        bid.side = OrderSide::Buy;
        bid.price = price("15");

        std::future<oms::PlacementResult> placement;
        decltype(fixture.start(withdraw)) withdrawal;

        if (orderFirst) {
            placement = place(db, queue, bid);
        }
        else {
            withdrawal = fixture.start(withdraw);
        }

        const bool firstWaiting = waitForContenders(blocker, 1);

        if (orderFirst) {
            withdrawal = fixture.start(withdraw);
        }
        else {
            placement = place(db, queue, bid);
        }

        const bool concurrent = firstWaiting && waitForContenders(blocker, 2);
        blocker.commit();

        RaceResult result{concurrent, withdrawal.get(), placement.get()};
        queue.waitIdle();
        return result;
    }

    struct AccountSnapshot {
            std::string csv;
            bool valid;
    };

    AccountSnapshot readAccountSnapshot(Fixture& fixture) {
        constexpr auto snapshot = R"sql(
            SELECT CONCAT_WS(',', (SELECT status FROM fund_transfers), (SELECT COUNT(*) FROM orders),
                trim_scale(initial), trim_scale(delta), trim_scale(balance),
                trim_scale(reserved), trim_scale(available)),
                available = 0 AND (
                    (balance = 0 AND reserved = 0 AND delta = -0.15) OR
                    (balance = 0.15 AND reserved = 0.15 AND delta = 0)
                )
            FROM account_snapshot WHERE id = -1
        )sql";
        const auto result = fixture.run([&](Transaction& tx) { return tx.exec(snapshot); });
        const auto row = result.one_row();
        return {row[0].as<std::string>(), row[1].as<bool>()};
    }

    void writeRaceResult(
        std::ostream& report,
        int run,
        bool concurrent,
        const AccountSnapshot& snapshot,
        const std::string& errors
    ) {
        report << run << ',' << concurrent << ',' << snapshot.csv << ',' << std::quoted(errors)
               << std::endl;
        REQUIRE(report.good());
    }
}

TEST_CASE(
    "Ten independent withdrawals race LIMIT placement for the entire balance",
    "[postgres][reconciliation]"
) {
    std::ofstream report("withdrawal-races.csv");
    REQUIRE(report.is_open());
    report
        << "run,waiters_verified,transfer,orders,initial,posted,balance,reserved,available,violations\n";

    int withdrawals = 0;
    int reservations = 0;
    for (int run = 1; run <= 10; ++run) {
        CAPTURE(run);
        Fixture fixture;
        initialize(fixture);

        // Чередуем порядок входа в очередь блокировок.
        const bool orderFirst = run % 2 == 0;
        const auto [concurrent, transfer, placed] = runWithdrawalRace(fixture, orderFirst);

        const auto errors = violations(fixture);
        const auto snapshot = readAccountSnapshot(fixture);
        writeRaceResult(report, run, concurrent, snapshot, errors);

        CHECK(concurrent);
        CHECK(errors.empty());
        CHECK(snapshot.valid);
        REQUIRE(transfer);
        REQUIRE(placed);

        const bool withdrawn = transfer->status == TransferStatus::Completed;
        CHECK(withdrawn != placed->has_value());
        withdrawals += withdrawn;
        reservations += placed->has_value();

        if (!*placed) {
            CHECK(placed->error() == oms::PlacementError::InsufficientFunds);
        }
    }

    CHECK(withdrawals > 0);
    CHECK(reservations > 0);
}

TEST_CASE(
    "Cancellation and execution reconcile the same resting order",
    "[postgres][reconciliation]"
) {
    Fixture fixture;
    initialize(fixture);

    database::Database db(fixture.scopedConfig(), 2);
    db.connect();
    oms::MarketQueue queue(4, 5s);

    const auto ask = place(db, queue, limit()).get();

    REQUIRE(ask);
    REQUIRE(*ask);

    auto canceled = std::make_shared<std::promise<std::expected<oms::Cancellation, Status>>>();
    auto future = canceled->get_future();
    oms::cancelOrder(db, queue, ask->value().id, seller, [canceled](auto result) {
        canceled->set_value(std::move(result));
    });

    auto execution = place(db, queue, marketBuy()).get();
    auto cancel = future.get();
    queue.waitIdle();

    REQUIRE(execution);
    REQUIRE(*execution);
    REQUIRE(cancel);

    const bool filled = execution->value().progress.status == OrderStatus::Filled;
    CHECK(filled != cancel->has_value());
    if (!*cancel) {
        CHECK(cancel->error() == oms::CancelError::InvalidOrderState);
    }

    CHECK(violations(fixture).empty());
    CHECK(fixture.run([filled](Transaction& tx) {
        constexpr auto query = R"sql(
            SELECT (SELECT COUNT(*) FROM trades) = $1::integer
                AND NOT EXISTS (SELECT FROM reservations WHERE remaining_amount <> 0)
        )sql";
        return tx.exec(query, pqxx::params{static_cast<int>(filled)}).one_row()[0].as<bool>();
    }));
}

TEST_CASE(
    "Posting faults and statement timeouts roll back the whole withdrawal",
    "[postgres][reconciliation]"
) {
    Fixture fixture;
    initialize(fixture);

    for (const bool timeout : {false, true}) {
        const auto result = fixture.runResult([timeout](Transaction& tx) {
            const auto posted = withdraw(tx).value();
            if (posted.status != TransferStatus::Completed) {
                throw std::logic_error("Withdrawal was not posted");
            }

            if (!timeout) {
                throw std::runtime_error("Injected failure after posting");
            }

            constexpr auto deadline = "SET LOCAL statement_timeout = '50ms'";
            constexpr auto delay = "SELECT pg_sleep(1)";
            tx.exec(deadline);
            tx.exec(delay);
            return true;
        });

        REQUIRE_FALSE(result);
        CHECK(result.error() == (timeout ? Status::Timeout : Status::Internal));

        CHECK(violations(fixture).empty());
        CHECK(fixture.run([](Transaction& tx) {
            constexpr auto empty = R"sql(
                SELECT NOT EXISTS (SELECT FROM fund_transfers)
                    AND NOT EXISTS (SELECT FROM ledger_transactions)
                    AND NOT EXISTS (SELECT FROM ledger_entries)
            )sql";
            return tx.exec(empty).one_row()[0].as<bool>();
        }));
    }
}

TEST_CASE("Reconciliation detects inconsistent financial records", "[postgres][reconciliation]") {
    Fixture fixture;
    initialize(fixture);

    SECTION("Active reserve below the unfilled sell quantity") {
        database::Database db(fixture.scopedConfig(), 2);
        db.connect();
        oms::MarketQueue queue(4, 5s);

        const auto ask = place(db, queue, limit()).get();
        queue.waitIdle();

        REQUIRE(ask);
        REQUIRE(*ask);
        REQUIRE(violations(fixture).empty());

        fixture.run([](Transaction& tx) {
            constexpr auto reduce = R"sql(
                UPDATE reservations
                SET remaining_amount = remaining_amount / 2
                WHERE status = 'ACTIVE'
            )sql";
            tx.exec(reduce);
            return true;
        });

        CHECK(violations(fixture).contains("order_reserve:"));
    }

    SECTION("Unbalanced withdrawal entries") {
        REQUIRE(fixture.run(withdraw).value().status == TransferStatus::Completed);
        REQUIRE(violations(fixture).empty());

        fixture.run([](Transaction& tx) {
            constexpr auto corrupt =
                "UPDATE ledger_entries SET amount = amount * 2 WHERE amount > 0";
            tx.exec(corrupt);
            return true;
        });

        const auto errors = violations(fixture);
        CHECK(errors.contains("account:"));
        CHECK(errors.contains("asset_entries:"));
    }

    SECTION("Executed trade without settlement") {
        database::Database db(fixture.scopedConfig(), 2);
        db.connect();
        oms::MarketQueue queue(4, 5s);

        const auto ask = place(db, queue, limit()).get();
        REQUIRE(ask);
        REQUIRE(*ask);

        const auto buy = place(db, queue, marketBuy()).get();
        queue.waitIdle();
        REQUIRE(buy);
        REQUIRE(*buy);
        REQUIRE(buy->value().progress.status == OrderStatus::Filled);
        REQUIRE(violations(fixture).empty());

        removeSettlement(fixture);
        CHECK(violations(fixture).contains("trade:"));
    }

    SECTION("Completed withdrawal without settlement") {
        REQUIRE(fixture.run(withdraw).value().status == TransferStatus::Completed);
        REQUIRE(violations(fixture).empty());

        removeSettlement(fixture);
        CHECK(violations(fixture).contains("transfer:"));
    }
}

TEST_CASE(
    "PostgreSQL aborts one deadlocked transaction and the pool recovers",
    "[postgres][reconciliation]"
) {
    Fixture fixture;
    initialize(fixture);

    database::Database db(fixture.scopedConfig(), 2);
    db.connect();

    auto first = std::make_shared<std::promise<void>>();
    auto second = std::make_shared<std::promise<void>>();
    auto left = first->get_future().share();
    auto right = second->get_future().share();

    auto lockPair = [&](int id, int other, auto signal, auto ready) {
        auto done = std::make_shared<std::promise<Status>>();
        auto future = done->get_future();
        db.submit(
            [=](Transaction& tx) {
                constexpr auto lock = "SELECT id FROM accounts WHERE id = $1 FOR UPDATE";
                tx.exec(lock, pqxx::params{id}).one_row();
                signal->set_value();
                if (ready.wait_for(3s) != std::future_status::ready) {
                    throw std::runtime_error("Other transaction failed to acquire its first lock");
                }
                tx.exec(lock, pqxx::params{other}).one_row();
            },
            [done](Status status) { done->set_value(status); }
        );
        return future;
    };

    auto a = lockPair(-1, -2, first, right);
    auto b = lockPair(-2, -1, second, left);
    const auto one = a.get();
    const auto two = b.get();

    const bool firstAborted = one == Status::Retryable && two == Status::OK;
    const bool secondAborted = two == Status::Retryable && one == Status::OK;
    CHECK((firstAborted || secondAborted));

    std::promise<Status> recovered;
    db.check_ready([&](Status status) { recovered.set_value(status); });
    CHECK(recovered.get_future().get() == Status::OK);

    CHECK(violations(fixture).empty());
}

TEST_CASE(
    "A locked market preserves FIFO while another market commits",
    "[postgres][reconciliation]"
) {
    Fixture fixture;
    initialize(fixture);

    fixture.run([](Transaction& tx) {
        constexpr auto activate = "UPDATE markets SET status = 'ACTIVE' WHERE id = -2";
        constexpr auto fund = "INSERT INTO accounts VALUES (-4, -1, -1, 'USER', 0.01)";
        constexpr auto capture =
            "INSERT INTO baseline SELECT id, balance FROM accounts WHERE id = -4";
        tx.exec(activate);
        tx.exec(fund);
        tx.exec(capture);
        return true;
    });

    const auto config = fixture.scopedConfig();
    database::Database db(config, 2);
    db.connect();
    oms::MarketQueue queue(4, 8s);
    pqxx::connection connection(config.connection_string);
    pqxx::work blocker(connection);
    const auto lock =
        "SELECT id FROM " + blocker.quote_name(config.schema) + ".markets WHERE id = -1 FOR UPDATE";
    blocker.exec(lock).one_row();

    auto maker = place(db, queue, limit());
    const bool waiting = waitForContenders(blocker, 1);
    auto taker = place(db, queue, marketBuy());

    auto independent = limit(buyer);
    independent.marketId = inactiveMarket;
    independent.side = OrderSide::Buy;
    independent.price = price("1");
    independent.quantity = quantity("0.005");
    auto other = place(db, queue, independent);

    const auto progress = other.wait_for(3s);
    const auto queued = taker.wait_for(0s);
    blocker.commit();

    const auto ask = maker.get();
    const auto buy = taker.get();
    const auto bid = other.get();
    queue.waitIdle();

    CHECK(waiting);
    CHECK(progress == std::future_status::ready);
    CHECK(queued == std::future_status::timeout);

    REQUIRE(ask);
    REQUIRE(*ask);
    REQUIRE(buy);
    REQUIRE(*buy);
    REQUIRE(bid);
    REQUIRE(*bid);

    CHECK(buy->value().progress.status == OrderStatus::Filled);
    CHECK(bid->value().progress.status == OrderStatus::Open);

    CHECK(violations(fixture).empty());
}

TEST_CASE(
    "Order keys survive lost admission replies and concurrent retries",
    "[postgres][reconciliation]"
) {
    Fixture fixture;
    initialize(fixture);
    auto command = limit();
    command.requestKey = "same-order";
    std::optional<OrderId> committed;
    const bool lostReply = GENERATE(false, true);
    if (lostReply) {
        committed = fixture.run([&](Transaction& tx) {
            return oms::AdmissionService::acceptForPlacement(tx, command).value().order.id;
        });
    }
    database::Database db(fixture.scopedConfig(), 2);
    db.connect();
    oms::MarketQueue queue(4, 5s);
    if (committed) {
        oms::recoverMarkets(db, queue);
    }

    auto first = place(db, queue, command);
    auto second = place(db, queue, command);
    const auto original = first.get();
    const auto replay = second.get();
    REQUIRE(original);
    REQUIRE(*original);
    REQUIRE(replay);
    REQUIRE(*replay);
    CHECK(original->value().id == replay->value().id);
    CHECK_FALSE(replay->value().progress.matchingPending);
    if (committed) {
        CHECK(original->value().id == *committed);
    }

    const auto executed = place(db, queue, marketBuy()).get();
    REQUIRE(executed);
    REQUIRE(*executed);
    const auto filled = place(db, queue, command).get();
    REQUIRE(filled);
    REQUIRE(*filled);
    CHECK(filled->value().id == original->value().id);
    CHECK(filled->value().progress.status == OrderStatus::Filled);

    command.marketId = inactiveMarket;
    const auto conflict = place(db, queue, command).get();
    REQUIRE(conflict);
    REQUIRE_FALSE(*conflict);
    CHECK(conflict->error() == oms::PlacementError::RequestConflict);
    queue.waitIdle();
    const bool unique = fixture.run([](Transaction& tx) {
        constexpr auto counts = R"sql(
            SELECT (SELECT COUNT(*) FROM orders) = 2
               AND (SELECT COUNT(*) FROM reservations) = 2
               AND (SELECT COUNT(*) FROM trades) = 1
        )sql";
        return tx.exec(counts).one_row()[0].as<bool>();
    });
    CHECK(unique);
    CHECK(violations(fixture).empty());
}
