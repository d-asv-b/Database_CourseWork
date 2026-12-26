#pragma once

#include "../api/api.hpp"
#include "../catalog/catalog_service.hpp"
#include "../db/catalog_repository.hpp"
#include "../db/database.hpp"
#include "../db/demo_repository.hpp"
#include "../db/identity_repository.hpp"
#include "../db/session_repository.hpp"
#include "../identity/authentication_service.hpp"
#include "../identity/password_hasher.hpp"
#include "../identity/registration_service.hpp"
#include "../identity/session_service.hpp"
#include "config.hpp"
#include "db/writer_lease.hpp"
#include "oms/market_queue.hpp"
#include "simulation/controller.hpp"

#include <memory>
#include <thread>

namespace exchange::app {
    class App {
        private:
            Config _config;
            database::WriterLease _writer;
            database::Database _db;
            oms::MarketQueue _marketQueue;
            simulation::Controller _simulation;
            database::DemoRepository _demo;
            database::CatalogRepository _catalogRepository;
            catalog::CatalogService _catalog;
            database::IdentityRepository _identityRepository;
            database::SessionRepository _sessionRepository;
            std::shared_ptr<identity::PasswordHasher> _hasher;
            identity::RegistrationService _registration;
            identity::SessionService _sessions;
            identity::AuthenticationService _authentication;
            server::API _api;
            std::jthread _notificationListener;

        public:
            App(const Config& config);
            ~App();

            void initialize();
            void start();
    };
}
