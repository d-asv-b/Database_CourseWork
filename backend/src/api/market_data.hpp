#pragma once

namespace exchange::database {
    class Database;
}
namespace exchange::identity {
    class SessionService;
}

namespace exchange::server {
    void registerMarketDataRoutes(database::Database& db, identity::SessionService& sessions);
}
