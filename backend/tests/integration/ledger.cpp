#include "identity_schema.hpp"
#include "test_database.hpp"

#include "db/database.hpp"
#include "ledger/ledger_service.hpp"

#include <array>
#include <chrono>
#include <expected>
#include <future>
#include <memory>
#include <stdexcept>
#include <string_view>
#include <type_traits>
#include <utility>

#include <catch2/catch_test_macros.hpp>
#include <pqxx/pqxx>

namespace {
    using namespace exchange;
    using namespace exchange::ledger;
    using namespace exchange::types;
    using namespace std::chrono_literals;
    using database::Transaction;

    constexpr AccountId buyerQuote{1};
    constexpr AccountId sellerBase{2};
    constexpr AccountId systemQuote{3};
    constexpr AccountId buyerBase{4};
    constexpr AccountId sellerQuote{5};

    Amount amount(std::string_view text) {
        return Amount{Decimal::fromString(text)};
    }

    class Fixture {
        public:
            test::IdentitySchema schema{test::databaseConfig(), true};
            database::Database db{schema.config, 2};

            Fixture() {
                pqxx::work tx(schema.admin);
                tx.exec(R"sql(
                    INSERT INTO users (id, email, name, pwd_hash)
                    VALUES (1, 'buyer@example.test', 'Buyer', '!'),
                           (2, 'seller@example.test', 'Seller', '!');
                    INSERT INTO assets (id, symbol, name, decimals)
                    VALUES (1, 'BTC', 'Bitcoin', 8), (2, 'USDT', 'Tether', 6);
                    INSERT INTO markets (
                        id, base_asset_id, quote_asset_id, tick_size, quantity_step, min_quantity, status
                    )
                    VALUES (1, 1, 2, 0.01, 0.001, 0.001, 'ACTIVE');
                    INSERT INTO orders (
                        id, user_id, market_id, side, order_type, quantity, price, matching_pending
                    )
                    VALUES (1, 1, 1, 'BUY', 'LIMIT', 0.02, 30100, true),
                           (2, 2, 1, 'SELL', 'LIMIT', 0.01, 30000, false);
                    INSERT INTO accounts (id, user_id, asset_id, account_type, balance)
                    VALUES (1, 1, 2, 'USER', 1000), (2, 2, 1, 'USER', 0.1),
                           (3, NULL, 2, 'SYSTEM', 5000), (4, 1, 1, 'USER', 0),
                           (5, 2, 2, 'USER', 0);
                    INSERT INTO reservations (id, account_id, order_id, amount, remaining_amount)
                    VALUES (1, 1, 1, 602, 602), (2, 2, 2, 0.01, 0.01);
                    INSERT INTO fund_transfers (id, account_id, direction, amount, request_key)
                    VALUES (1, 1, 'DEPOSIT', 25, 'deposit'),
                           (2, 1, 'WITHDRAW', 500, 'reserved'),
                           (3, 1, 'DEPOSIT', 1, 'overflow'),
                           (4, 1, 'WITHDRAW', 398, 'withdraw');
                    INSERT INTO trades (id, market_id, buy_order_id, sell_order_id, price, quantity)
                    VALUES (1, 1, 1, 2, 30000, 0.01)
                )sql");
                tx.commit();
                db.connect();
            }

            template <typename Work> auto start(Work work) {
                using Value = std::invoke_result_t<Work&, Transaction&>;
                auto promise =
                    std::make_shared<std::promise<std::expected<Value, database::Status>>>();
                auto future = promise->get_future();
                db.query(std::move(work), [promise](auto result) {
                    promise->set_value(std::move(result));
                });
                return future;
            }

            template <typename Work> auto run(Work work) {
                auto future = start(std::move(work));
                REQUIRE(future.wait_for(8s) == std::future_status::ready);
                return future.get();
            }

            bool sqlCheck(const char* sql) {
                pqxx::read_transaction read(schema.admin);
                return read.exec(sql).one_row_ref()[0].as<bool>();
            }
    };

    auto deposit() {
        return std::array{Entry{systemQuote, amount("-25")}, Entry{buyerQuote, amount("25")}};
    }

    auto tradeEntries() {
        return std::array{
            Entry{sellerQuote, amount("300")},
            Entry{buyerBase, amount("0.01")},
            Entry{buyerQuote, amount("-300")},
            Entry{sellerBase, amount("-0.01")}
        };
    }

    auto settlement() {
        return std::array{
            ReservationUse{ReservationId{2}, sellerBase, amount("0.01"), amount("0")},
            ReservationUse{ReservationId{1}, buyerQuote, amount("300"), amount("301")}
        };
    }
}

TEST_CASE(
    "Ledger rejects a duplicate source and reconciles a deposit with POSTED entries",
    "[integration][postgres]"
) {
    Fixture fixture;
    auto one = fixture.start([](Transaction& tx) {
        return LedgerService::post(tx, FundTransferId{1}, deposit());
    });
    auto two = fixture.start([](Transaction& tx) {
        auto reverse = deposit();
        std::swap(reverse[0], reverse[1]);
        return LedgerService::post(tx, FundTransferId{1}, reverse);
    });
    REQUIRE(one.wait_for(8s) == std::future_status::ready);
    REQUIRE(two.wait_for(8s) == std::future_status::ready);
    const auto first = one.get();
    const auto second = two.get();
    REQUIRE(first);
    REQUIRE(second);
    REQUIRE(first->has_value() != second->has_value());
    CHECK((!(*first) ? first->error() : second->error()) == PostingError::AlreadyPosted);
    CHECK(fixture.sqlCheck(R"sql(
        SELECT (SELECT count(*) FROM ledger_transactions WHERE type = 'DEPOSIT') = 1 AND
               (SELECT count(*) = 2 AND sum(amount) = 0 AND bool_and(balance_type = 'POSTED')
                FROM ledger_entries) AND
               (SELECT balance FROM accounts WHERE id = 1) = 1025 AND
               (SELECT balance FROM accounts WHERE id = 3) = 4975 AND
               (SELECT remaining_amount FROM reservations WHERE id = 1) = 602
    )sql"));
}

TEST_CASE(
    "Ledger rejects invalid entries, uncovered reserves and overflow without writes",
    "[integration][postgres]"
) {
    Fixture fixture;
    auto check = [&](FundTransferId source,
                     const std::array<Entry, 2>& entries,
                     PostingError error) {
        const auto result =
            fixture.run([&](Transaction& tx) { return LedgerService::post(tx, source, entries); });
        REQUIRE(result);
        REQUIRE_FALSE(*result);
        CHECK(result->error() == error);
    };

    check(
        FundTransferId{1},
        {Entry{buyerQuote, amount("24")}, Entry{systemQuote, amount("-25")}},
        PostingError::Unbalanced
    );
    check(
        FundTransferId{1},
        {Entry{buyerBase, amount("25")}, Entry{systemQuote, amount("-25")}},
        PostingError::Unbalanced
    );
    check(
        FundTransferId{1},
        {Entry{buyerQuote, amount("0.0000001")}, Entry{systemQuote, amount("-0.0000001")}},
        PostingError::InvalidEntry
    );
    check(
        FundTransferId{1},
        {Entry{buyerQuote, amount("0")}, Entry{systemQuote, amount("0")}},
        PostingError::InvalidEntry
    );
    check(
        FundTransferId{2},
        {Entry{buyerQuote, amount("-500")}, Entry{systemQuote, amount("500")}},
        PostingError::InsufficientFunds
    );
    check(FundTransferId{99}, deposit(), PostingError::UnknownSource);
    check(
        FundTransferId{1},
        {Entry{buyerQuote, amount("-25")}, Entry{systemQuote, amount("25")}},
        PostingError::InvalidSource
    );
    CHECK(fixture.sqlCheck("SELECT balance = 1000 FROM accounts WHERE id = 1"));

    {
        pqxx::work tx(fixture.schema.admin);
        tx.exec("UPDATE accounts SET balance = 99999999999999999999 WHERE id = 1");
        tx.commit();
    }
    check(
        FundTransferId{3},
        {Entry{buyerQuote, amount("1")}, Entry{systemQuote, amount("-1")}},
        PostingError::BalanceOutOfRange
    );
    CHECK(fixture.sqlCheck(R"sql(
        SELECT NOT EXISTS (SELECT FROM ledger_transactions) AND
               NOT EXISTS (SELECT FROM ledger_entries) AND
               (SELECT balance FROM accounts WHERE id = 3) = 5000
    )sql"));
}

TEST_CASE(
    "Ledger settles both assets and rolls back the entire group with its caller",
    "[integration][postgres]"
) {
    Fixture fixture;
    const auto invalid = fixture.run([](Transaction& tx) {
        auto uses = settlement();
        uses[1].remaining = amount("303");
        return LedgerService::post(tx, TradeId{1}, tradeEntries(), uses);
    });
    REQUIRE(invalid);
    REQUIRE_FALSE(*invalid);
    CHECK(invalid->error() == PostingError::InvalidReservation);

    const auto aborted = fixture.run([](Transaction& tx) {
        const auto result = LedgerService::post(tx, TradeId{1}, tradeEntries(), settlement());
        if (!result) {
            return false;
        }
        throw std::runtime_error("Caller aborted after posting");
    });
    CHECK_FALSE(aborted);
    CHECK(fixture.sqlCheck(R"sql(
        SELECT NOT EXISTS (SELECT FROM ledger_transactions) AND
               NOT EXISTS (SELECT FROM ledger_entries) AND
               (SELECT balance FROM accounts WHERE id = 1) = 1000 AND
               (SELECT remaining_amount FROM reservations WHERE id = 1) = 602 AND
               (SELECT status FROM reservations WHERE id = 2) = 'ACTIVE'
    )sql"));

    {
        pqxx::work tx(fixture.schema.admin);
        tx.exec(R"sql(
            CREATE FUNCTION reject_buyer_credit() RETURNS trigger LANGUAGE plpgsql AS $$
            BEGIN
                IF NEW.account_id = 4 THEN
                    RAISE EXCEPTION 'Test failure while inserting ledger entry';
                END IF;
                RETURN NEW;
            END $$;
            CREATE TRIGGER reject_buyer_credit BEFORE INSERT ON ledger_entries
                FOR EACH ROW EXECUTE FUNCTION reject_buyer_credit()
        )sql");
        tx.commit();
    }
    const auto failedInsert = fixture.run([](Transaction& tx) {
        return LedgerService::post(tx, TradeId{1}, tradeEntries(), settlement());
    });
    CHECK_FALSE(failedInsert);
    CHECK(fixture.sqlCheck(R"sql(
        SELECT NOT EXISTS (SELECT FROM ledger_transactions) AND
               NOT EXISTS (SELECT FROM ledger_entries) AND
               (SELECT balance FROM accounts WHERE id = 1) = 1000 AND
               (SELECT remaining_amount FROM reservations WHERE id = 1) = 602 AND
               (SELECT status FROM reservations WHERE id = 2) = 'ACTIVE'
    )sql"));
    {
        pqxx::work tx(fixture.schema.admin);
        tx.exec("DROP TRIGGER reject_buyer_credit ON ledger_entries");
        tx.commit();
    }

    const auto posted = fixture.run([](Transaction& tx) {
        return LedgerService::post(tx, TradeId{1}, tradeEntries(), settlement());
    });
    REQUIRE(posted);
    REQUIRE(*posted);
    CHECK(fixture.sqlCheck(R"sql(
        SELECT (SELECT count(*) = 1 AND bool_and(type = 'TRADE') FROM ledger_transactions) AND
               (SELECT count(*) FROM ledger_entries) = 4 AND
               NOT EXISTS (
                   SELECT FROM ledger_entries e JOIN accounts a ON a.id = e.account_id
                   GROUP BY a.asset_id HAVING sum(e.amount) <> 0
               ) AND
               (SELECT balance FROM accounts WHERE id = 1) = 700 AND
               (SELECT balance FROM accounts WHERE id = 2) = 0.09 AND
               (SELECT balance FROM accounts WHERE id = 4) = 0.01 AND
               (SELECT balance FROM accounts WHERE id = 5) = 300 AND
               (SELECT remaining_amount = 301 AND status = 'ACTIVE' FROM reservations WHERE id = 1) AND
               (SELECT remaining_amount = 0 AND status = 'CONSUMED' FROM reservations WHERE id = 2)
    )sql"));
}

TEST_CASE("Ledger withdraws the entire available balance", "[integration][postgres]") {
    Fixture fixture;
    const auto result = fixture.run([](Transaction& tx) {
        const std::array entries{
            Entry{buyerQuote, amount("-398")},
            Entry{systemQuote, amount("398")}
        };
        return LedgerService::post(tx, FundTransferId{4}, entries);
    });

    REQUIRE(result);
    REQUIRE(*result);
    CHECK(fixture.sqlCheck(R"sql(
        SELECT (SELECT count(*) FROM ledger_transactions WHERE type = 'WITHDRAW' AND fund_transfer_id = 4) = 1 AND
               (SELECT count(*) = 2 AND bool_and(balance_type = 'POSTED') AND
                       bool_or(account_id = 1 AND amount = -398) AND
                       bool_or(account_id = 3 AND amount = 398) FROM ledger_entries) AND
               (SELECT balance FROM accounts WHERE id = 1) = 602 AND
               (SELECT balance FROM accounts WHERE id = 3) = 5398 AND
               (SELECT remaining_amount = 602 AND status = 'ACTIVE' FROM reservations WHERE id = 1)
    )sql"));
}

TEST_CASE("Ledger releases the unused limit after a full fill", "[integration][postgres]") {
    Fixture fixture;
    {
        pqxx::work tx(fixture.schema.admin);
        tx.exec(R"sql(
            UPDATE orders SET quantity = 0.01 WHERE id = 1;
            UPDATE reservations SET amount = 301, remaining_amount = 301 WHERE id = 1
        )sql");
        tx.commit();
    }

    const auto result = fixture.run([](Transaction& tx) {
        auto uses = settlement();
        uses[1].remaining = amount("0");
        return LedgerService::post(tx, TradeId{1}, tradeEntries(), uses);
    });

    REQUIRE(result);
    REQUIRE(*result);
    CHECK(fixture.sqlCheck(R"sql(
        SELECT (SELECT remaining_amount = 0 AND status = 'RELEASED' FROM reservations WHERE id = 1) AND
               (SELECT remaining_amount = 0 AND status = 'CONSUMED' FROM reservations WHERE id = 2) AND
               (SELECT balance FROM accounts WHERE id = 1) = 700 AND
               (SELECT count(*) FROM ledger_entries) = 4 AND
               (SELECT amount FROM ledger_entries WHERE account_id = 1) = -300
    )sql"));
}

TEST_CASE("Ledger rejects split trade entries with correct totals", "[integration][postgres]") {
    Fixture fixture;
    const auto result = fixture.run([](Transaction& tx) {
        const auto trade = tradeEntries();
        const std::array entries{
            Entry{sellerQuote, amount("500")},
            Entry{sellerQuote, amount("-200")},
            trade[1],
            trade[2],
            trade[3]
        };
        return LedgerService::post(tx, TradeId{1}, entries, settlement());
    });

    REQUIRE(result);
    REQUIRE_FALSE(*result);
    CHECK(result->error() == PostingError::InvalidSource);
    CHECK(fixture.sqlCheck(R"sql(
        SELECT NOT EXISTS (SELECT FROM ledger_transactions) AND
               NOT EXISTS (SELECT FROM ledger_entries) AND
               (SELECT bool_and(remaining_amount = amount AND status = 'ACTIVE') FROM reservations) AND
               (SELECT balance FROM accounts WHERE id = 5) = 0
    )sql"));
}

TEST_CASE(
    "Ledger rejects another order's reservation on the same account",
    "[integration][postgres]"
) {
    Fixture fixture;
    {
        pqxx::work tx(fixture.schema.admin);
        tx.exec(R"sql(
            INSERT INTO orders (id, user_id, market_id, side, order_type, quantity, price, matching_pending)
            VALUES (3, 1, 1, 'BUY', 'LIMIT', 0.01, 30100, false);
            INSERT INTO reservations (id, account_id, order_id, amount, remaining_amount)
            VALUES (3, 1, 3, 301, 301)
        )sql");
        tx.commit();
    }

    const auto result = fixture.run([](Transaction& tx) {
        auto uses = settlement();
        uses[1] = ReservationUse{ReservationId{3}, buyerQuote, amount("300"), amount("0")};
        return LedgerService::post(tx, TradeId{1}, tradeEntries(), uses);
    });

    REQUIRE(result);
    REQUIRE_FALSE(*result);
    CHECK(result->error() == PostingError::InvalidReservation);
    CHECK(fixture.sqlCheck(R"sql(
        SELECT NOT EXISTS (SELECT FROM ledger_transactions) AND
               NOT EXISTS (SELECT FROM ledger_entries) AND
               (SELECT bool_and(remaining_amount = amount AND status = 'ACTIVE') FROM reservations) AND
               (SELECT balance FROM accounts WHERE id = 1) = 1000
    )sql"));
}
