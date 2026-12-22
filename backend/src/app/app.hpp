#pragma once

#include "../api/api.hpp"
#include "../db/database.hpp"

namespace exchange::app {
    class App {
        private:
            database::Database _db;
            server::API _api;

        public:
            App(const Config& config);
            ~App() = default;

            void initialize();
            void start();
    };
}
