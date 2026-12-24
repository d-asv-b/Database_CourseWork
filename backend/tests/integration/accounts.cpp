#include "identity_schema.hpp"
#include "test_database.hpp"

#include "db/account_repository.hpp"
#include "db/database.hpp"

#include <chrono>
#include <expected>
#include <future>
#include <memory>
#include <thread>

#include <catch2/catch_test_macros.hpp>

using namespace exchange;
using namespace exchange::types;
using namespace std::chrono_literals;
using database::AccountRepository;

TEST_CASE("Concurrent opening returns one user or system account", "[integration][postgres]") {
    auto config = test::databaseConfig();
    config.timeout = 10s;
    test::IdentitySchema schema(config, true);
    database::Database db(schema.config, 2);
    db.connect();
    pqxx::work gate(schema.admin);
    gate.exec("INSERT INTO assets VALUES (1,'BTC','Bitcoin',8)");
    gate.exec("INSERT INTO users(id,email,name,pwd_hash) VALUES (1,'a@example.org','A','x')");
    gate.commit();

    std::optional<UserId> owner;
    SECTION("user account") {
        owner = UserId{1};
    }
    SECTION("system account") {
        owner = std::nullopt;
    }

    auto open = [&] {
        auto result = std::make_shared<std::promise<std::expected<AccountId, database::Status>>>();
        db.query(
            [owner](database::Transaction& tx) {
                return AccountRepository::getOrCreate(tx, owner, AssetId{1});
            },
            [result](auto id) { result->set_value(id); }
        );
        return result->get_future();
    };
    pqxx::work lock(schema.admin);
    lock.exec("LOCK TABLE accounts IN SHARE MODE");
    auto first = open();
    auto second = open();
    const auto deadline = std::chrono::steady_clock::now() + 5s;
    while (lock.exec(
                   "SELECT count(*) FROM pg_locks WHERE relation='accounts'::regclass "
                   "AND mode='RowExclusiveLock' AND NOT granted"
           )
               .one_row()[0]
               .as<int>() < 2) {
        REQUIRE(std::chrono::steady_clock::now() < deadline);
        std::this_thread::sleep_for(10ms);
    }
    lock.commit();
    auto a = first.get();
    auto b = second.get();
    REQUIRE(a.has_value());
    REQUIRE(b.has_value());
    CHECK(*a == *b);
    pqxx::nontransaction check(schema.admin);
    const auto row = check.exec("SELECT account_type, balance = 0 FROM accounts").one_row();
    CHECK(row[0].as<std::string>() == (owner ? "USER" : "SYSTEM"));
    CHECK(row[1].as<bool>());
}

TEST_CASE("Available subtracts only active reservation remainders", "[integration][postgres]") {
    test::IdentitySchema schema(test::databaseConfig(), true);
    database::Database db(schema.config, 1);
    db.connect();
    pqxx::work seed(schema.admin);
    seed.exec(R"sql(
        INSERT INTO users(id,email,name,pwd_hash) VALUES (1,'a@example.org','A','x');
        INSERT INTO assets VALUES (1,'BTC','Bitcoin',8),(2,'USD','Dollar',2);
        INSERT INTO markets VALUES (1,1,2,1,1,1,'ACTIVE');
        INSERT INTO accounts VALUES (1,1,1,'USER',10.25),(2,1,2,'USER',5);
        INSERT INTO orders(id,user_id,market_id,side,order_type,quantity,price,matching_pending)
            SELECT i,1,1,'SELL','LIMIT',3,1,false FROM generate_series(1,4) i;
        INSERT INTO reservations(account_id,order_id,amount,remaining_amount,status)
            VALUES (1,1,3,1,'ACTIVE'),(1,2,3,3,'ACTIVE'),
                   (1,3,3,0,'RELEASED'),(1,4,3,0,'CONSUMED');
    )sql");
    seed.commit();
    std::vector<database::AccountView> rows;
    std::promise<database::Status> done;
    db.submit(
        [&](database::Transaction& tx) { rows = AccountRepository::list(tx, UserId{1}); },
        [&](auto status) { done.set_value(status); }
    );
    REQUIRE(done.get_future().get() == database::Status::OK);
    REQUIRE(rows.size() == 2);
    CHECK(rows[0].balance == Amount{Decimal::fromString("10.25")});
    CHECK(rows[0].reserved == Amount{Decimal{4}});
    CHECK(rows[0].available == Amount{Decimal::fromString("6.25")});
    CHECK(rows[1].available == rows[1].balance);
}
