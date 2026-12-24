#include "generator.hpp"

#include "domain/arithmetic.hpp"
#include "domain/value.hpp"

#include <algorithm>
#include <optional>
#include <set>
#include <stdexcept>
#include <utility>

namespace exchange::simulation {
    namespace {
        using namespace types;
        constexpr std::uint32_t wholeWeight = 10000;

        Decimal offset(const MarketConfig& market, std::uint64_t ticks) {
            return market.tick.value() * Decimal{static_cast<std::int64_t>(ticks)};
        }

        Price ceiling(const MarketConfig& market) {
            const auto upperTicks = std::uint64_t{market.spreadTicks} + market.jitterTicks;
            return Price{market.referencePrice.value() + offset(market, upperTicks)};
        }

        Quantity sizeAt(const MarketConfig& market, std::uint32_t steps) {
            return Quantity{
                market.minimumQuantity.value() + market.quantityStep.value() * Decimal{steps}
            };
        }

        void validateMarket(const MarketConfig& market) {
            const bool validUnits =
                market.tick.value().isPositive() && market.quantityStep.value().isPositive();
            if (market.market.value() <= 0 || !validUnits || market.spreadTicks == 0) {
                throw std::invalid_argument("Invalid simulation market units or spread");
            }

            const auto upperTicks = std::uint64_t{market.spreadTicks} + market.jitterTicks;
            const bool positiveBid = market.referencePrice.value() > offset(market, upperTicks);
            const bool priceOnGrid =
                market.referencePrice.value().isMultipleOf(market.tick.value());
            const bool validMinimum =
                market.minimumQuantity.value().isPositive() &&
                market.minimumQuantity.value().isMultipleOf(market.quantityStep.value());
            if (!positiveBid || !priceOnGrid || !validMinimum) {
                throw std::invalid_argument(
                    "Invalid simulation reference price or minimum quantity"
                );
            }

            // Проверяем представимость максимального бюджета до запуска генератора.
            (void)notional(ceiling(market), sizeAt(market, market.extraQuantitySteps));
        }

        void validate(const Config& config) {
            if (config.interval.count() <= 0 || config.bots.empty() || config.markets.empty()) {
                throw std::invalid_argument(
                    "Simulation requires markets, bots and a positive interval"
                );
            }

            std::set<MarketId> markets;
            for (const auto& market : config.markets) {
                validateMarket(market);
                if (!markets.insert(market.market).second) {
                    throw std::invalid_argument("Duplicate simulation market");
                }
            }

            std::set<std::pair<UserId, MarketId>> bots;
            std::set<UserId> users;
            for (const auto& bot : config.bots) {
                const bool validStrategy = bot.strategy == Strategy::LiquidityProvider ||
                                           bot.strategy == Strategy::RandomTaker;
                const bool validWeights =
                    bot.buyWeight <= wholeWeight && bot.cancelWeight <= wholeWeight;
                const bool newBot = bots.emplace(bot.user, bot.market).second;
                if (bot.user.value() <= 0 || !validStrategy || !validWeights || !newBot ||
                    !markets.contains(bot.market)) {
                    throw std::invalid_argument("Invalid or duplicate simulation bot");
                }
                users.insert(bot.user);
            }

            std::set<std::pair<UserId, AssetId>> funded;
            for (const auto& funds : config.funds) {
                const bool newFunding = funded.emplace(funds.user, funds.asset).second;
                const bool validAmount = funds.amount.value().isPositive();
                if (!newFunding || !validAmount || funds.asset.value() <= 0 ||
                    !users.contains(funds.user)) {
                    throw std::invalid_argument("Invalid or duplicate simulation funding");
                }
            }
        }
    }

    Generator::Generator(Config config) : _config(std::move(config)), _random(_config.seed) {
        validate(_config);
    }

    const Config& Generator::config() const noexcept {
        return _config;
    }

    std::size_t Generator::choose(std::size_t count) {
        if (count == 0) {
            throw std::invalid_argument("Cannot choose from an empty set");
        }
        // Одинаковая последовательность на разных реализациях стандартной библиотеки.
        const auto bound = static_cast<std::uint64_t>(count);
        const auto threshold = (std::uint64_t{0} - bound) % bound;
        auto sample = _random();
        while (sample < threshold) {
            sample = _random();
        }
        return static_cast<std::size_t>(sample % bound);
    }

    Intent Generator::next(std::optional<types::Price> reference) {
        const auto& bot = _config.bots[choose(_config.bots.size())];
        const auto market = std::ranges::find(_config.markets, bot.market, &MarketConfig::market);
        if (market == _config.markets.end()) {
            throw std::logic_error("Simulation bot market is missing");
        }

        auto settings = *market;
        if (reference) {
            settings.referencePrice = *reference;
            validateMarket(settings);
        }

        const bool buy = choose(wholeWeight) < bot.buyWeight;
        const bool cancel = choose(wholeWeight) < bot.cancelWeight;
        const auto steps = choose(std::size_t{settings.extraQuantitySteps} + 1);
        const auto quantity = sizeAt(settings, static_cast<std::uint32_t>(steps));
        const auto side = buy ? OrderSide::Buy : OrderSide::Sell;

        if (bot.strategy == Strategy::RandomTaker) {
            oms::PlaceOrder order{bot.user, bot.market, side, OrderType::Market, quantity, {}, {}};
            if (buy) {
                order.maxQuoteAmount = notional(ceiling(settings), quantity);
            }
            return {std::move(order), cancel};
        }

        const auto ticks =
            std::uint64_t{settings.spreadTicks} + choose(std::size_t{settings.jitterTicks} + 1);
        const auto delta = offset(settings, ticks);
        const auto price =
            buy ? settings.referencePrice.value() - delta : settings.referencePrice.value() + delta;
        return {{bot.user, bot.market, side, OrderType::Limit, quantity, Price{price}, {}}, cancel};
    }
}
