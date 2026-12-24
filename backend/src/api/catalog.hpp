#pragma once

namespace exchange::catalog {
    class CatalogService;
}

namespace exchange::identity {
    class SessionService;
}

namespace exchange::server {
    void registerCatalogRoutes(
        catalog::CatalogService& service,
        identity::SessionService& sessions
    );
}
