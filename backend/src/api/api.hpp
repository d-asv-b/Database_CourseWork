#pragma once

#include "api/http.hpp"

namespace exchange::server {
    class API {
        private:
            using Callback = http::Callback;

            app::ServerConfig _config;

            database::Database& _db;

            void add_handlers();

            void base_handler(const drogon::HttpRequestPtr& req, Callback&& callback);
            void health_handler(const drogon::HttpRequestPtr& req, Callback&& callback);
            void ready_handler(const drogon::HttpRequestPtr& req, Callback&& callback);
            void echo_handler(const drogon::HttpRequestPtr& req, Callback&& callback);

        public:
            API(const app::ServerConfig& config, database::Database& db);
            ~API() = default;

            void initialize();
            void start_server();
    };
}
