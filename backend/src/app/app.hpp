#pragma once

#include "../api/api.hpp"
#include "../db/database.hpp"
#include "../db/demo_repository.hpp"
#include "../db/identity_repository.hpp"
#include "../identity/registration_service.hpp"

namespace exchange::app {
    class App {
        private:
            database::Database _db;
            database::DemoRepository _demo;
            database::IdentityRepository _identityRepository;
            identity::RegistrationService _registration;
            server::API _api;

        public:
            App(const Config& config);
            ~App() = default;

            void initialize();
            void start();
    };
}
