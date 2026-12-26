#include "app.hpp"

#include "api/accounts.hpp"
#include "api/analytics.hpp"
#include "api/authentication.hpp"
#include "api/authorization.hpp"
#include "api/catalog.hpp"
#include "api/market_data.hpp"
#include "api/notifications.hpp"
#include "api/orders.hpp"
#include "api/registration.hpp"
#include "api/simulation.hpp"
#include "api/transfers.hpp"
#include "config.hpp"
#include "oms/recovery.hpp"

#include <cstddef>
#include <memory>
#include <utility>

#include <spdlog/spdlog.h>

namespace exchange::app {
    App::App(const Config& config)
        : _config(config),
          _writer(config.database),
          _db(config.database, config.execution.worker_threads, &_writer),
          _marketQueue(config.execution.market_queue_size, config.execution.market_queue_timeout),
          _simulation(_db, _marketQueue),
          _demo(_db),
          _catalog(_db, _catalogRepository, _marketQueue),
          _identityRepository(_db),
          _sessionRepository(_db),
          _hasher(
              std::make_shared<identity::PasswordHasher>(
                  static_cast<std::ptrdiff_t>(config.auth.password_max_in_flight)
              )
          ),
          _registration(_identityRepository, _hasher),
          _sessions(_sessionRepository, config.auth.access_ttl, config.auth.refresh_ttl),
          _authentication(_identityRepository, _sessions, *_hasher, config.auth),
          _api(config.server, _demo, [this](database::Completion done) {
              _db.check_ready(std::move(done));
          }) {}

    App::~App() {
        // Колбэк БД может запустить проверку пароля. После disconnect новые запросы
        // к БД получат отказ, пока сервисы ещё живы.
        if (_notificationListener.joinable()) {
            _notificationListener.request_stop();
            _notificationListener.join();
        }
        _simulation.shutdown();
        _marketQueue.stop();
        _marketQueue.waitIdle();
        _db.disconnect();
        _hasher->waitForTasks();
    }

    void App::initialize() {
        spdlog::info("Connecting to PostgreSQL...");
        _writer.acquire();
        _db.connect();
        spdlog::info("Database connection established.");

        oms::recoverMarkets(_db, _marketQueue);
        _simulation.initialize();

        spdlog::info("Initializing API...");
        _api.initialize();
        _notificationListener = server::registerNotifications(_config, _sessions);
        server::registerCatalogRoutes(_catalog, _sessions);
        server::registerAnalyticsRoutes(_db, _sessions);
        server::registerMarketDataRoutes(_db, _sessions);
        server::registerMetricsRoute(_sessions);
        server::registerIdentityRoute(_registration);
        server::registerAccountRoute(_db, _sessions, _marketQueue);
        server::registerTransferRoutes(_db, _sessions);
        server::registerSimulationRoutes(_simulation, _sessions);
        server::registerOrderRoutes(_db, _marketQueue, _sessions);
        server::registerAuthenticationRoutes(
            _authentication,
            _sessions,
            _config.server,
            _config.auth.secure_cookie
        );

        spdlog::info("Application initialized.");
    }

    void App::start() {
        spdlog::info("Starting API server...");
        _api.start_server();
    }
}
