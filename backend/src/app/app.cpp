#include "app.hpp"

#include "api/authentication.hpp"
#include "api/registration.hpp"
#include "config.hpp"

#include <cstddef>
#include <memory>
#include <utility>

#include <spdlog/spdlog.h>

namespace exchange::app {
    App::App(const Config& config)
        : _config(config),
          _db(config.database, config.execution.worker_threads),
          _demo(_db),
          _identityRepository(_db),
          _sessionRepository(_db),
          _hasher(
              std::make_shared<identity::PasswordHasher>(
                  static_cast<std::ptrdiff_t>(config.auth.password_max_in_flight)
              )
          ),
          _registration(_identityRepository, _hasher),
          _sessions(_sessionRepository, config.auth.access_ttl, config.auth.refresh_ttl),
          _authentication(_sessionRepository, _sessions, *_hasher, config.auth),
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
        server::registerAuthenticationRoutes(
            _authentication,
            _sessions,
            _config.server,
            _config.auth.secure_cookie,
            _config.auth.refresh_ttl
        );

        spdlog::info("Application initialized.");
    }

    void App::start() {
        spdlog::info("Starting API server...");
        _api.start_server();
    }
}
