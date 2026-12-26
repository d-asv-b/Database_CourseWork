#include "api/domain_json.hpp"
#include "app/config.hpp"
#include "db/database.hpp"
#include "db/simulation_repository.hpp"
#include "db/status.hpp"
#include "domain/enums.hpp"
#include "domain/id.hpp"
#include "domain/value.hpp"
#include "oms/cancellation.hpp"
#include "oms/market_queue.hpp"
#include "oms/order.hpp"
#include "oms/placement.hpp"
#include "simulation/generator.hpp"
#include "simulation/simulator.hpp"

#include <chrono>
#include <cstdlib>
#include <exception>
#include <expected>
#include <fstream>
#include <future>
#include <iostream>
#include <map>
#include <optional>
#include <stdexcept>
#include <string>
#include <string_view>
#include <utility>
#include <variant>
#include <vector>

#include <json/json.h>

namespace {
    using namespace exchange;
    using namespace types;
    using server::fromJson;
    using server::toJson;
    using Sequence = Json::ArrayIndex;

    simulation::Config loadConfig(database::Database& db) {
        std::promise<std::expected<simulation::Config, database::Status>> result;
        db.query(database::simulation_repository::load, [&result](auto value) {
            result.set_value(std::move(value));
        });
        auto config = result.get_future().get().value();
        if (config.markets.size() != 1) {
            throw std::runtime_error("Expected one scenario market");
        }
        return config;
    }

    Json::Value placement(const oms::PlaceOrder& order) {
        Json::Value item;
        item["action"] = "place";
        item["user"] = toJson(order.userId);
        item["market"] = toJson(order.marketId);
        item["side"] = toJson(order.side);
        item["type"] = toJson(order.type);
        item["quantity"] = toJson(order.quantity);
        item["price"] = toJson(order.price);
        item["budget"] = toJson(order.maxQuoteAmount);
        return item;
    }

    oms::PlaceOrder parsePlacement(const Json::Value& item) {
        return {
            fromJson<UserId>(item["user"]),
            fromJson<MarketId>(item["market"]),
            fromJson<OrderSide>(item["side"]),
            fromJson<OrderType>(item["type"]),
            fromJson<Quantity>(item["quantity"]),
            fromJson<std::optional<Price>>(item["price"]),
            fromJson<std::optional<Amount>>(item["budget"])
        };
    }

    // Техническая ошибка прерывает опыт. Бизнес-отказ входит в результат команды.
    std::string outcome(const oms::Placement& result) {
        if (result) {
            return std::string{toString(result->progress.status)};
        }
        switch (result.error()) {
            case oms::PlacementError::MarketNotFound:
                return "MARKET_NOT_FOUND";
            case oms::PlacementError::InvalidOrder:
                return "INVALID_ORDER";
            case oms::PlacementError::AccountBlocked:
                return "ACCOUNT_BLOCKED";
            case oms::PlacementError::InsufficientFunds:
                return "INSUFFICIENT_FUNDS";
        }
        throw std::logic_error("Unknown placement error");
    }

    std::vector<Price> readReferences(const char* path, Sequence count) {
        std::ifstream input(path);
        Json::Value prices;
        input >> prices;
        const bool validHours = prices.size() == 12 || prices.size() == 24;
        if (!prices.isArray() || !validHours) {
            throw std::invalid_argument("Expected 12 or 24 reference prices");
        }
        if (count % prices.size() != 0) {
            throw std::invalid_argument("Expected equal steps per hour");
        }

        std::vector<Price> references;
        for (const auto& value : prices) {
            references.push_back(fromJson<Price>(value));
        }
        return references;
    }

    Json::Value record(
        database::Database& db,
        oms::MarketQueue& queue,
        Sequence count,
        const std::vector<Price>& references
    ) {
        simulation::Simulator simulator(db, queue, loadConfig(db));
        simulator.prepare();
        Json::Value journal(Json::arrayValue);
        std::map<OrderId, Sequence> positions;
        for (Sequence index = 0; index < count; ++index) {
            std::optional<Price> reference;
            if (!references.empty()) {
                const auto stepsPerHour = count / references.size();
                reference = references[index / stepsPerHour];
            }
            const auto step = simulator.step(reference);
            Json::Value item;
            if (step.cancellation) {
                const auto& canceled =
                    std::get<simulation::CancelResult>(step.outcome).value().value();
                item["action"] = "cancel";
                item["user"] = toJson(step.intent.placement.userId);
                item["target"] = positions.at(*step.cancellation);
                item["result"] = toJson(canceled.progress.status);
            }
            else {
                const auto& placed = std::get<oms::PlacementResult>(step.outcome).value();
                item = placement(step.intent.placement);
                item["accepted"] = placed.has_value();
                item["result"] = outcome(placed);
                if (placed) {
                    positions.emplace(placed->id, index);
                }
            }

            item["index"] = index;
            journal.append(std::move(item));
        }
        return journal;
    }

    void replay(database::Database& db, oms::MarketQueue& queue, const Json::Value& journal) {
        // Отмена ссылается на позицию команды размещения, а не на ID из другой БД.
        std::map<Sequence, OrderId> orders;
        for (Sequence index = 0; index < journal.size(); ++index) {
            const auto& item = journal[index];
            if (fromJson<int>(item["index"]) != static_cast<int>(index)) {
                throw std::runtime_error("Invalid journal order");
            }

            std::string status;
            if (item["action"] == "cancel") {
                const auto target = orders.at(item["target"].asUInt());
                std::promise<simulation::CancelResult> result;
                oms::cancelOrder(
                    db,
                    queue,
                    target,
                    fromJson<UserId>(item["user"]),
                    [&result](auto value) { result.set_value(std::move(value)); }
                );
                const auto canceled = result.get_future().get().value().value();
                status = toString(canceled.progress.status);
            }
            else if (item["action"] == "place") {
                std::promise<oms::PlacementResult> result;
                oms::placeOrder(db, queue, parsePlacement(item), [&result](auto value) {
                    result.set_value(std::move(value));
                });
                const auto placed = result.get_future().get().value();
                if (item.isMember("accepted")) {
                    const bool accepted = fromJson<bool>(item["accepted"]);
                    if (accepted != placed.has_value()) {
                        throw std::runtime_error(
                            "Different placement acceptance at command " + std::to_string(index)
                        );
                    }
                }
                status = outcome(placed);
                if (placed) {
                    orders.emplace(index, placed->id);
                }
            }
            else {
                throw std::invalid_argument("Unknown scenario command");
            }

            if (item["result"] != status) {
                throw std::runtime_error("Different outcome at command " + std::to_string(index));
            }
        }
    }

    app::DatabaseConfig isolatedConfig() {
        const auto* name = std::getenv("PGDATABASE");
        const std::string databaseName = name ? name : "";
        constexpr std::string_view prefix = "exchange_scenario_";
        const bool validPrefix = databaseName.starts_with(prefix);
        const bool validLength = databaseName.size() == prefix.size() + 32;
        const bool validSuffix =
            databaseName.find_first_not_of("0123456789abcdef", prefix.size()) == std::string::npos;
        if (!validPrefix || !validLength || !validSuffix) {
            throw std::runtime_error("Use the isolated scenario launcher");
        }

        app::DatabaseConfig config;
        config.connection_string = "connect_timeout=5 dbname=" + databaseName;
        return config;
    }
}

int main(int argc, char** argv) {
    try {
        if (argc != 4 && argc != 5) {
            throw std::invalid_argument("Expected mode, command count and journal path");
        }
        const auto count = std::stoul(argv[2]);
        if (count < 1 || count > 10000) {
            throw std::invalid_argument("Invalid command count");
        }

        exchange::database::Database db(isolatedConfig(), 1);
        db.connect();
        exchange::oms::MarketQueue queue(8, std::chrono::seconds{5});
        const std::string_view mode = argv[1];
        if (mode == "record") {
            const auto steps = static_cast<Json::ArrayIndex>(count);
            std::vector<Price> references;
            if (argc == 5) {
                references = readReferences(argv[4], steps);
            }
            const auto journal = record(db, queue, steps, references);
            std::ofstream output;
            output.exceptions(std::ios::badbit | std::ios::failbit);
            output.open(argv[3]);
            output << journal;
            output.close();
        }
        else if (mode == "replay") {
            std::ifstream input(argv[3]);
            Json::Value journal;
            input >> journal;
            if (!journal.isArray() || journal.size() != count) {
                throw std::invalid_argument("Invalid command journal");
            }
            replay(db, queue, journal);
        }
        else {
            throw std::invalid_argument("Unknown mode");
        }
        return 0;
    }
    catch (const std::exception& error) {
        std::cerr << error.what() << '\n';
        return 1;
    }
}
