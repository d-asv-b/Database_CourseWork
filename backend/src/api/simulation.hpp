#pragma once
namespace exchange::identity {
    class SessionService;
}
namespace exchange::simulation {
    class Controller;
}
namespace exchange::server {
    void registerSimulationRoutes(
        simulation::Controller& controller,
        identity::SessionService& sessions
    );
}
