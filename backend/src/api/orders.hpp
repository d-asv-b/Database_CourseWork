#pragma once

namespace exchange::database {
    class Database;
}

namespace exchange::identity {
    class SessionService;
}

namespace exchange::oms {
    class MarketQueue;
}

namespace exchange::server {
    void registerOrderRoutes(
        database::Database& db,
        oms::MarketQueue& queue,
        identity::SessionService& sessions
    );
}
