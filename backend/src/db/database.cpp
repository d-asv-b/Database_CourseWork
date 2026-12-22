#include "database.hpp"

#include <string>
#include <unordered_map>

#include <pqxx/nontransaction>

namespace exchange::database {
    Database::Database(const app::DatabaseConfig& config)
        : _config(config)
    {}

    void Database::connect() {
        if (is_ready()) {
            return;
        }

        std::unordered_map<std::string, std::string> mapping = {
            { "host", _config.host },
            { "port", std::to_string(_config.port) },
            { "user", _config.user },
            { "password", _config.password },
            { "dbname", _config.name },
            { "connect_timeout", std::to_string(_config.connect_timeout.count()) }
        };

        _conn.emplace(mapping);
    }

    void Database::disconnect() {
        _conn.reset();
    }

    bool Database::is_ready() {
        if (!_conn || !_conn->is_open()) {
            return false;
        }

        try {
            pqxx::nontransaction txn{*_conn};
            return !txn.exec("SELECT 1").empty();
        }
        catch (const pqxx::failure&) {
            return false;
        }
    }
}
