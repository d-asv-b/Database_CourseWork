#pragma once

#include "api/http.hpp"

namespace exchange::database {
    class DemoRepository;
}

namespace exchange::server {
    class API {
        public:
            using CheckReady = std::function<void(database::Completion)>;

        private:
            using Callback = http::Callback;

            app::ServerConfig _config;

            database::DemoRepository& _demo;
            CheckReady _check_ready;

            void add_handlers();

            void base_handler(const drogon::HttpRequestPtr& req, Callback&& callback);
            void health_handler(const drogon::HttpRequestPtr& req, Callback&& callback);
            void ready_handler(const drogon::HttpRequestPtr& req, Callback&& callback);
            void echo_handler(const drogon::HttpRequestPtr& req, Callback&& callback);

        public:
            API(const app::ServerConfig& config, database::DemoRepository& demo, CheckReady check_ready);
            ~API() = default;

            void initialize();
            void start_server();
    };
}
