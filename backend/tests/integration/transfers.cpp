#include "identity_schema.hpp"
#include "test_database.hpp"

#include "db/database.hpp"
#include "db/transfer_repository.hpp"
#include "transfers/transfer_service.hpp"

#include <barrier>
#include <chrono>
#include <expected>
#include <future>
#include <memory>
#include <string>
#include <string_view>
#include <utility>

#include <catch2/catch_test_macros.hpp>
#include <pqxx/pqxx>

namespace {
    using namespace exchange;
    using namespace exchange::types;
    using namespace std::chrono_literals;
    using transfers::Command;
    using transfers::TransferService;

    constexpr UserId owner{1};
    constexpr UserId other{2};
    constexpr AssetId usd{1};

    Command command(std::string key, TransferDirection direction, std::string_view amount) {
        return {usd, direction, Amount{Decimal::fromString(amount)}, std::move(key)};
    }

    class Fixture {
        public:
            test::IdentitySchema schema{test::databaseConfig(), true};
            database::Database db{schema.config, 2};

            using TransferResult = std::expected<transfers::Transfer, transfers::Error>;
            using Result = std::expected<TransferResult, database::Status>;

            Fixture() {
                pqxx::work tx(schema.admin);
                tx.exec(R"sql(
                    INSERT INTO assets VALUES (1, 'USD', 'Dollar', 2), (2, 'BTC', 'Bitcoin', 8);
                    INSERT INTO users (id, email, name, pwd_hash)
                    VALUES (1, 'buyer@example.org', 'Buyer', '!'), (2, 'other@example.org', 'Other', '!');
                    INSERT INTO accounts VALUES (1, NULL, 1, 'SYSTEM', 1000), (2, 1, 1, 'USER', 100);
                    SELECT setval(pg_get_serial_sequence('accounts', 'id'), 2);
                    INSERT INTO markets VALUES (1, 1, 2, 1, 1, 1, 'ACTIVE');
                    INSERT INTO orders (id, user_id, market_id, side, order_type, quantity, price, matching_pending)
                    VALUES (1, 1, 1, 'SELL', 'LIMIT', 80, 1, false);
                    INSERT INTO reservations (account_id, order_id, amount, remaining_amount)
                    VALUES (2, 1, 80, 80)
                )sql");
                tx.commit();
                db.connect();
            }

            std::future<Result> start(Command input, std::barrier<>* gate = nullptr) {
                auto promise = std::make_shared<std::promise<Result>>();
                auto future = promise->get_future();
                db.query(
                    [input = std::move(input), gate](database::Transaction& tx) {
                        if (gate) {
                            gate->arrive_and_wait();
                        }
                        return TransferService::execute(tx, owner, input);
                    },
                    [promise](auto result) { promise->set_value(std::move(result)); }
                );
                return future;
            }

            transfers::Transfer run(Command input) {
                auto future = start(std::move(input));
                REQUIRE(future.wait_for(8s) == std::future_status::ready);
                const auto result = future.get();
                REQUIRE(result);
                REQUIRE(*result);
                return **result;
            }

            bool sqlCheck(const char* sql) {
                pqxx::read_transaction tx(schema.admin);
                return tx.exec(sql).one_row_ref()[0].as<bool>();
            }
    };
}

TEST_CASE(
    "Transfers retain outcomes and reject a different body under the same key",
    "[integration][postgres]"
) {
    Fixture fixture;
    const auto withdrawal = command("withdraw", TransferDirection::Withdraw, "50");
    const auto denied = fixture.run(withdrawal);
    CHECK(denied.status == TransferStatus::Rejected);
    CHECK_FALSE(denied.completedAt);

    const auto deposit = command("deposit", TransferDirection::Deposit, "50");
    // Имитируем потерю HTTP-ответа после фиксации.
    auto lost = fixture.start(deposit);
    REQUIRE(lost.wait_for(8s) == std::future_status::ready);
    const auto deposited = lost.get();
    REQUIRE(deposited);
    REQUIRE(*deposited);
    const auto replay = fixture.run(command("deposit", TransferDirection::Deposit, "50.00"));
    CHECK(replay.id == (*deposited)->id);
    CHECK(replay.completedAt == (*deposited)->completedAt);
    CHECK(replay.status == TransferStatus::Completed);
    CHECK(fixture.run(withdrawal).id == denied.id);
    CHECK(fixture.run(withdrawal).status == TransferStatus::Rejected);
    CHECK(
        fixture.run(command("new-withdraw", TransferDirection::Withdraw, "50")).status ==
        TransferStatus::Completed
    );

    const auto conflict =
        fixture.start(command("deposit", TransferDirection::Withdraw, "50")).get();
    REQUIRE(conflict);
    REQUIRE_FALSE(*conflict);
    CHECK(conflict->error() == transfers::Error::KeyConflict);
    const auto offGrid =
        fixture.start(command("deposit", TransferDirection::Deposit, "50.001")).get();
    REQUIRE(offGrid);
    REQUIRE_FALSE(*offGrid);
    CHECK(offGrid->error() == transfers::Error::KeyConflict);
    CHECK(fixture.sqlCheck(R"sql(
        SELECT (SELECT count(*) FROM fund_transfers) = 3 AND
               (SELECT count(*) FROM ledger_transactions) = 2 AND
               (SELECT count(*) FROM ledger_entries) = 4 AND
               (SELECT balance FROM accounts WHERE id = 1) = 1000 AND
               (SELECT balance FROM accounts WHERE id = 2) = 100 AND
               (SELECT remaining_amount FROM reservations WHERE account_id = 2) = 80
    )sql"));

    auto history = std::make_shared<std::promise<bool>>();
    auto future = history->get_future();
    fixture.db.query(
        [cursor = replay.id](database::Transaction& tx) {
            const auto page = database::TransferRepository::history(tx, owner, cursor);
            return page.size() == 1 && page[0].status == TransferStatus::Rejected &&
                   database::TransferRepository::history(tx, other, std::nullopt).empty();
        },
        [history](auto result) { history->set_value(result.value_or(false)); }
    );
    CHECK(future.get());
}

TEST_CASE(
    "Concurrent transfer keys cannot post or spend an available balance twice",
    "[integration][postgres]"
) {
    Fixture fixture;
    std::string secondKey;
    SECTION("same key") {
        secondKey = "first";
    }
    SECTION("distinct keys") {
        secondKey = "second";
    }
    std::barrier gate(2);
    const auto withdrawal = command("first", TransferDirection::Withdraw, "20");
    auto first = fixture.start(withdrawal, &gate);
    auto second = fixture.start(command(secondKey, TransferDirection::Withdraw, "20"), &gate);
    REQUIRE(first.wait_for(8s) == std::future_status::ready);
    REQUIRE(second.wait_for(8s) == std::future_status::ready);
    const auto a = first.get();
    const auto b = second.get();
    REQUIRE(a);
    REQUIRE(b);
    REQUIRE(*a);
    REQUIRE(*b);
    if (secondKey == "first") {
        CHECK((*a)->id == (*b)->id);
        CHECK((*a)->status == TransferStatus::Completed);
        CHECK((*b)->status == TransferStatus::Completed);
    }
    else {
        CHECK((*a)->id != (*b)->id);
        CHECK((*a)->status != (*b)->status);
    }
    CHECK(fixture.sqlCheck(R"sql(
        SELECT (SELECT count(*) FROM ledger_transactions) = 1 AND
               (SELECT count(*) FROM ledger_entries) = 2 AND
               (SELECT balance FROM accounts WHERE id = 1) = 1020 AND
               (SELECT balance FROM accounts WHERE id = 2) = 80
    )sql"));
}

TEST_CASE(
    "Failure after ledger posting rolls back and keeps the key reusable",
    "[integration][postgres]"
) {
    Fixture fixture;
    {
        pqxx::work tx(fixture.schema.admin);
        tx.exec(R"sql(
            CREATE FUNCTION fail_completed() RETURNS trigger LANGUAGE plpgsql AS $$
            BEGIN
                RAISE EXCEPTION 'Test failure after posting';
            END $$;
            CREATE TRIGGER fail_completed BEFORE UPDATE ON fund_transfers
                FOR EACH ROW EXECUTE FUNCTION fail_completed()
        )sql");
        tx.commit();
    }
    const auto input = command("atomic", TransferDirection::Deposit, "10");
    auto pending = fixture.start(input);
    REQUIRE(pending.wait_for(8s) == std::future_status::ready);
    CHECK_FALSE(pending.get());
    CHECK(fixture.sqlCheck(R"sql(
        SELECT NOT EXISTS (SELECT FROM fund_transfers) AND
               NOT EXISTS (SELECT FROM ledger_transactions) AND
               NOT EXISTS (SELECT FROM ledger_entries) AND
               (SELECT balance FROM accounts WHERE id = 1) = 1000 AND
               (SELECT balance FROM accounts WHERE id = 2) = 100
    )sql"));
    {
        pqxx::work tx(fixture.schema.admin);
        tx.exec("DROP TRIGGER fail_completed ON fund_transfers");
        tx.commit();
    }
    CHECK(fixture.run(input).status == TransferStatus::Completed);
    auto missing = command("empty-system", TransferDirection::Deposit, "0.001");
    missing.assetId = AssetId{2};
    CHECK(fixture.run(missing).status == TransferStatus::Rejected);
    CHECK(fixture.sqlCheck(R"sql(
        SELECT count(*) = 2 AND bool_and(balance = 0) FROM accounts WHERE asset_id = 2
    )sql"));
}
