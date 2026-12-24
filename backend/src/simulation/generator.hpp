#pragma once

#include "domain/id.hpp"
#include "domain/value.hpp"
#include "oms/order.hpp"

#include <chrono>
#include <cstddef>
#include <cstdint>
#include <optional>
#include <random>
#include <string>
#include <vector>

namespace exchange::simulation {
    enum class Strategy {
        LiquidityProvider,
        RandomTaker
    };

    struct MarketConfig {
            types::MarketId market;
            types::Price referencePrice;
            types::Price tick;
            types::Quantity quantityStep;
            types::Quantity minimumQuantity;
            std::uint32_t spreadTicks;
            std::uint32_t jitterTicks;
            std::uint32_t extraQuantitySteps;
    };

    struct BotConfig {
            types::UserId user;
            types::MarketId market;
            Strategy strategy;
            // Вероятности в базисных пунктах. 10 000 соответствует 100%.
            std::uint32_t buyWeight;
            std::uint32_t cancelWeight;
    };

    struct InitialFunds {
            types::UserId user;
            types::AssetId asset;
            types::Amount amount;
    };

    struct Config {
            // Один и тот же ключ повторно использует начальные пополнения этого запуска.
            std::string runKey;
            std::uint64_t seed;
            std::chrono::milliseconds interval;
            std::vector<MarketConfig> markets;
            std::vector<BotConfig> bots;
            std::vector<InitialFunds> funds;
    };

    struct Intent {
            oms::PlaceOrder placement;
            bool tryCancel;
    };

    class Generator {
        public:
            explicit Generator(Config config);

            [[nodiscard]]
            const Config& config() const noexcept;

            [[nodiscard]]
            Intent next(std::optional<types::Price> reference = std::nullopt);

            // Число выбирается равномерно, в том числе для массива кандидатов на отмену.
            [[nodiscard]]
            std::size_t choose(std::size_t count);

        private:
            Config _config;
            std::mt19937_64 _random;
    };
}
