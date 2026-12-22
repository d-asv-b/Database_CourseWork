#pragma once

#include "../app/config.hpp"
#include "../db/database.hpp"

#include <drogon/drogon.h>

namespace exchange::server {
    class API {
        private:
            using Callback = std::function<
                void(const drogon::HttpResponsePtr&)
            >;

            app::ServerConfig _config;

            database::Database& _db;

            void add_handlers();

            void base_handler(const drogon::HttpRequestPtr& req, Callback&& callback);
            void health_handler(const drogon::HttpRequestPtr& req, Callback&& callback);
            void ready_handler(const drogon::HttpRequestPtr& req, Callback&& callback);

        public:
            API(const app::ServerConfig& config, database::Database& db);
            ~API() = default;

            void initialize();
            void start_server();
    };
}
