#pragma once

#include "app/config.hpp"

#include <memory>

#include <pqxx/pqxx>

namespace exchange::database {
    std::unique_ptr<pqxx::connection> openConnection(const app::DatabaseConfig& config);
}
