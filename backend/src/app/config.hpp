#pragma once

#include <spdlog/common.h>

#include <chrono>
#include <string>

namespace exchange::app {
    enum class LogEnvironment {
        dev,
        prod
    };

    struct ServerConfig {
        std::string host = "0.0.0.0";
        std::uint16_t port = 8080;
        std::size_t io_threads = 2;
        std::string cors_origin;
    };

    struct DatabaseConfig {
        std::string host = "127.0.0.1";
        std::uint16_t port = 5432;

        std::string name = "exchange";
        std::string user;
        std::string password;

        std::size_t pool_size = 8;
        std::size_t queue_size = 32;
        std::chrono::milliseconds timeout{5000};
        std::chrono::seconds connect_timeout{5};
    };

    struct LoggingConfig {
        LogEnvironment env = LogEnvironment::dev;
        spdlog::level::level_enum level = spdlog::level::debug;
        std::string format = "text";
        bool text_color = true;
    };

    struct ExecutionConfig {
        std::size_t worker_threads = 8;
    };

    struct Config {
        ServerConfig server;
        DatabaseConfig database;
        LoggingConfig logging;
        ExecutionConfig execution;

        static Config load();

        void validate() const;
    };
}
