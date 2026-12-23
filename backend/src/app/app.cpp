#include "app.hpp"

#include "api/registration.hpp"
#include "config.hpp"

#include <spdlog/spdlog.h>

namespace exchange::app {
    App::App(const Config& config)
        : _db(config.database, config.execution.worker_threads),
          _demo(_db),
          _identityRepository(_db),
          _registration(_identityRepository),
          _api(config.server, _demo, [this](database::Completion done) {
              _db.check_ready(std::move(done));
          }) {}

    void App::initialize() {
        spdlog::info("Connecting to PostgreSQL...");
        _db.connect();
        spdlog::info("Database connection established.");

        //

        spdlog::info("Initializing API...");
        _api.initialize();
        server::registerIdentityRoute(_registration);

        spdlog::info("Application initialized.");
    }

    void App::start() {
        spdlog::info("Starting API server...");
        _api.start_server();
    }
}
