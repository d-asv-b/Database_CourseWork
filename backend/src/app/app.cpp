#include "app.hpp"

#include "config.hpp"

#include <spdlog/spdlog.h>

namespace exchange::app {
    App::App(const Config& config)
        : _db(config.database, config.execution.worker_threads), _api(config.server, _db)
    {}

    void App::initialize() {
        spdlog::info("Connecting to PostgreSQL...");
        _db.connect();
        spdlog::info("Database connection established.");

        //

        spdlog::info("Initializing API...");
        _api.initialize();

        spdlog::info("Application initialized.");
    }

    void App::start() {
        spdlog::info("Starting API server...");
        _api.start_server();
    }
}
