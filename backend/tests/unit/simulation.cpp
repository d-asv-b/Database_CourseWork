#include "simulation/generator.hpp"

#include "domain/arithmetic.hpp"

#include <chrono>
#include <stdexcept>

#include <catch2/catch_test_macros.hpp>

using namespace exchange;
using namespace exchange::types;
using namespace exchange::simulation;
using namespace std::chrono_literals;

namespace {
    Config scenario() {
        return {
            "deterministic",
            7429,
            10ms,
            {{MarketId{1},
              Price{Decimal{100}},
              Price{Decimal{1}},
              Quantity{Decimal{1}},
              Quantity{Decimal{2}},
              2,
              3,
              5}},
            {{UserId{1}, MarketId{1}, Strategy::LiquidityProvider, 5000, 2500},
             {UserId{2}, MarketId{1}, Strategy::RandomTaker, 5000, 1000}},
            {}
        };
    }
}

TEST_CASE("Simulation seed reproduces the order stream and cancellation choices", "[simulation]") {
    const auto config = scenario();
    Generator first(config);
    Generator replay(config);
    bool limit = false;
    bool market = false;
    bool canceled = false;
    bool buy = false;
    bool sell = false;

    for (int i = 0; i < 128; ++i) {
        const auto intent = first.next();
        const auto expected = replay.next();
        const auto& order = intent.placement;
        const auto& other = expected.placement;
        CHECK(intent.tryCancel == expected.tryCancel);
        CHECK(order.userId == other.userId);
        CHECK(order.marketId == other.marketId);
        CHECK(order.side == other.side);
        CHECK(order.type == other.type);
        CHECK(order.quantity == other.quantity);
        CHECK(order.price == other.price);
        CHECK(order.maxQuoteAmount == other.maxQuoteAmount);
        CHECK(order.quantity >= Quantity{Decimal{2}});
        CHECK(order.quantity <= Quantity{Decimal{7}});

        if (intent.tryCancel) {
            CHECK(first.choose(5) == replay.choose(5));
            canceled = true;
        }

        buy |= order.side == OrderSide::Buy;
        sell |= order.side == OrderSide::Sell;

        if (order.type == OrderType::Limit) {
            REQUIRE(order.price);
            CHECK_FALSE(order.maxQuoteAmount);
            const auto upperBid = Price{Decimal{98}};
            const auto lowerAsk = Price{Decimal{102}};
            const bool priceOnRightSide =
                order.side == OrderSide::Buy ? *order.price <= upperBid : *order.price >= lowerAsk;
            CHECK(priceOnRightSide);
            limit = true;
        }
        else {
            CHECK_FALSE(order.price);
            if (order.side == OrderSide::Buy) {
                REQUIRE(order.maxQuoteAmount);
                CHECK(*order.maxQuoteAmount == notional(Price{Decimal{105}}, order.quantity));
            }
            else {
                CHECK_FALSE(order.maxQuoteAmount);
            }
            market = true;
        }
    }

    CHECK(limit);
    CHECK(market);
    CHECK(buy);
    CHECK(sell);
    CHECK(canceled);
}

TEST_CASE(
    "Simulation rejects prices outside the grid and invalid bot distributions",
    "[simulation]"
) {
    auto config = scenario();
    SECTION("Spread would make bids negative") {
        config.markets[0].spreadTicks = 101;
    }
    SECTION("Duration cannot be zero") {
        config.interval = 0ms;
    }
    SECTION("Unknown bot market") {
        config.bots[0].market = MarketId{2};
    }
    SECTION("Weights cannot exceed one hundred percent") {
        config.bots[0].cancelWeight = 10001;
    }
    SECTION("A bot cannot receive duplicate deposits for an asset") {
        const InitialFunds funds{UserId{1}, AssetId{1}, Amount{Decimal{10}}};
        config.funds = {funds, funds};
    }

    CHECK_THROWS_AS(Generator(config), std::invalid_argument);
}
