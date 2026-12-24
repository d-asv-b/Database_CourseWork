#include "simulation_repository.hpp"

#include "db/database.hpp"
#include "db/domain_sql.hpp"

#include <chrono>
#include <cstdint>
#include <stdexcept>
#include <string>

namespace exchange::database::simulation_repository {
    bool restorePaused(Transaction& tx) {
        constexpr auto recover = R"sql(
            UPDATE simulation_control
            SET state = CASE WHEN state = 'RUNNING' THEN 'PAUSED' ELSE state END
            RETURNING state = 'PAUSED'
        )sql";
        return tx.exec(recover).one_row()[0].as<bool>();
    }

    bool save(Transaction& tx, const char* state) {
        constexpr auto update = "UPDATE simulation_control SET state = $1 RETURNING singleton";
        return tx.exec(update, pqxx::params{state}).one_row()[0].as<bool>();
    }

    simulation::Config load(Transaction& tx) {
        using namespace types;
        constexpr auto query = R"sql(
            SELECT c.seed, c.interval_ms, b.market_id, b.user_id, b.strategy, b.buy_weight,
                b.cancel_weight, s.reference_price, s.spread_ticks, s.jitter_ticks,
                s.extra_quantity_steps, m.tick_size, m.quantity_step, m.min_quantity
            FROM simulation_control AS c
            CROSS JOIN simulation_bots AS b
            JOIN simulation_markets AS s ON s.market_id = b.market_id
            JOIN markets AS m ON m.id = b.market_id
            ORDER BY b.market_id, b.user_id
            LIMIT 101
        )sql";
        const auto rows = tx.exec(query);
        simulation::Config config{};
        if (rows.empty() || rows.size() > 100) {
            return config;
        }
        config.runKey = "controller";
        config.seed = rows[0]["seed"].as<std::uint64_t>();
        config.interval = std::chrono::milliseconds(rows[0]["interval_ms"].as<int>());
        for (const auto row : rows) {
            const auto market = row["market_id"].as<MarketId>();
            if (config.markets.empty() || config.markets.back().market != market) {
                config.markets.push_back(
                    {market,
                     row["reference_price"].as<Price>(),
                     row["tick_size"].as<Price>(),
                     row["quantity_step"].as<Quantity>(),
                     row["min_quantity"].as<Quantity>(),
                     row["spread_ticks"].as<std::uint32_t>(),
                     row["jitter_ticks"].as<std::uint32_t>(),
                     row["extra_quantity_steps"].as<std::uint32_t>()}
                );
            }
            const auto strategy = row["strategy"].as<std::string>() == "MAKER"
                                      ? simulation::Strategy::LiquidityProvider
                                      : simulation::Strategy::RandomTaker;
            config.bots.push_back(
                {row["user_id"].as<UserId>(),
                 market,
                 strategy,
                 row["buy_weight"].as<std::uint32_t>(),
                 row["cancel_weight"].as<std::uint32_t>()}
            );
        }
        return config;
    }
}
