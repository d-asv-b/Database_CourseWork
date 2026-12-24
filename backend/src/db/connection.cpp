#include "connection.hpp"

#include <string>
#include <unordered_map>

namespace exchange::database {
    std::unique_ptr<pqxx::connection> openConnection(const app::DatabaseConfig& config) {
        if (!config.connection_string.empty()) {
            auto connection = std::make_unique<pqxx::connection>(config.connection_string);
            pqxx::nontransaction setup(*connection);
            const auto setTimeout =
                "SET statement_timeout = " + std::to_string(config.timeout.count());
            setup.exec(setTimeout);

            if (!config.schema.empty()) {
                const auto setSchema = "SET search_path TO " + setup.quote_name(config.schema);
                setup.exec(setSchema);
            }
            return connection;
        }

        std::unordered_map<std::string, std::string> options{
            {"host", config.host},
            {"port", std::to_string(config.port)},
            {"user", config.user},
            {"password", config.password},
            {"dbname", config.name},
            {"connect_timeout", std::to_string(config.connect_timeout.count())},
            {"options", "-c statement_timeout=" + std::to_string(config.timeout.count())}
        };

        return std::make_unique<pqxx::connection>(options);
    }
}
