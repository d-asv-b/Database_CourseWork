#pragma once

#include "../api/api.hpp"
#include "../db/database.hpp"
#include "../db/demo_repository.hpp"

namespace exchange::app {
    class App {
        private:
            database::Database _db;
            database::DemoRepository _demo;
            server::API _api;

        public:
            App(const Config& config);
            ~App() = default;

            void initialize();
            void start();
    };
}
