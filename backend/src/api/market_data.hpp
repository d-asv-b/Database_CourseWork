#pragma once

#include "db/market_data_repository.hpp"

#include <drogon/HttpRequest.h>

namespace exchange::database {
    class Database;
}
namespace exchange::identity {
    class SessionService;
}

namespace exchange::server {
    database::CandleRange parseTimeRange(const drogon::HttpRequestPtr& req);
    void registerMarketDataRoutes(database::Database& db, identity::SessionService& sessions);
}
