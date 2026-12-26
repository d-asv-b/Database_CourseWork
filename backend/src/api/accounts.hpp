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
    void registerAccountRoute(
        database::Database& db,
        identity::SessionService& sessions,
        oms::MarketQueue& queue
    );
}
