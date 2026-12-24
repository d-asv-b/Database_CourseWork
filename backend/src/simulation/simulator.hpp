#pragma once

#include "domain/value.hpp"
#include "oms/cancellation.hpp"
#include "oms/placement.hpp"
#include "simulation/generator.hpp"

#include <expected>
#include <functional>
#include <optional>
#include <stop_token>
#include <variant>

namespace exchange::simulation {
    using CancelResult = std::expected<oms::Cancellation, database::Status>;

    struct StepResult {
            Intent intent;
            std::optional<types::OrderId> cancellation;
            std::variant<oms::PlacementResult, CancelResult> outcome;
    };

    // Управляется одним потоком симуляции. Методы ждут завершения работы БД и OMS.
    class Simulator {
        public:
            using Observer = std::function<void(const StepResult&)>;

            Simulator(database::Database& db, oms::MarketQueue& queue, Config config);

            // Вызывается до выдачи команд. Повтор безопасен с тем же ключом и суммами.
            void prepare();

            [[nodiscard]]
            StepResult step(std::optional<types::Price> reference = std::nullopt);

            // При остановке завершаем уже отправленную команду и прекращаем генерацию.
            void run(std::stop_token stop, const Observer& observe);

        private:
            database::Database& _db;
            oms::MarketQueue& _queue;
            Generator _generator;
            bool _prepared{};
    };
}
