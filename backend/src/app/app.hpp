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

#include <memory>

namespace exchange::app {
    class App {
        private:
            Config _config;
            database::Database _db;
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

        public:
            App(const Config& config);
            ~App();

            void initialize();
            void start();
    };
}
