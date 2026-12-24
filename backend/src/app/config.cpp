#include "config.hpp"

#include <charconv>
#include <limits>
#include <stdexcept>
#include <string_view>

namespace exchange::app {
    namespace {
        // Ограничение совпадает с ёмкостью семафора PasswordHasher.
        constexpr std::size_t maxPasswordOperations = 16;

        std::string load_value(const char* name, const std::string& fallback) {
            const char* value = std::getenv(name);

            if (value && *value) {
                return std::string(value);
            }
            else {
                return fallback;
            }
        }

        std::string required_value(const char* name) {
            auto value = load_value(name, "");
            if (value.empty()) {
                throw std::runtime_error(std::string(name) + " is required and cannot be empty");
            }

            return value;
        }

        template <typename T>
        T load_number(const char* name, T fallback) {
            const auto value = load_value(name, "");
            if (value.empty()) {
                return fallback;
            }

            T number{};
            const auto end = value.data() + value.size();
            const auto [ptr, error] = std::from_chars(value.data(), end, number);
            if (error != std::errc{} || ptr != end || number <= 0) {
                throw std::runtime_error(std::string(name) + " must be a positive integer in range");
            }

            return number;
        }

        spdlog::level::level_enum parse_level(std::string_view level) {
            if (level == "trace") {
                return spdlog::level::trace;
            }

            if (level == "debug") {
                return spdlog::level::debug;
            }

            if (level == "info") {
                return spdlog::level::info;
            }

            if (level == "warn" || level == "warning") {
                return spdlog::level::warn;
            }

            if (level == "error") {
                return spdlog::level::err;
            }

            if (level == "critical") {
                return spdlog::level::critical;
            }

            if (level == "off") {
                return spdlog::level::off;
            }

            throw std::runtime_error("LOG_LEVEL must be trace, debug, info, warn, error, critical or off");
        }

        bool load_flag(const char* name, bool fallback) {
            const auto value = load_value(name, "");
            if (value.empty()) {
                return fallback;
            }

            if (value == "true" || value == "1") {
                return true;
            }

            if (value == "false" || value == "0") {
                return false;
            }

            throw std::runtime_error(std::string(name) + " must be true, false, 1 or 0");
        }

        AuthConfig load_auth() {
            AuthConfig auth;
            auth.access_ttl =
                std::chrono::seconds{load_number("AUTH_ACCESS_TTL", auth.access_ttl.count())};
            auth.refresh_ttl =
                std::chrono::seconds{load_number("AUTH_REFRESH_TTL", auth.refresh_ttl.count())};
            auth.login_window =
                std::chrono::seconds{load_number("AUTH_LOGIN_WINDOW", auth.login_window.count())};
            auth.login_email_limit = load_number("AUTH_LOGIN_EMAIL_LIMIT", auth.login_email_limit);
            auth.login_ip_limit = load_number("AUTH_LOGIN_IP_LIMIT", auth.login_ip_limit);
            auth.password_max_in_flight =
                load_number("AUTH_PASSWORD_MAX_IN_FLIGHT", auth.password_max_in_flight);
            auth.secure_cookie = load_flag("AUTH_SECURE_COOKIE", auth.secure_cookie);
            return auth;
        }

        LoggingConfig load_logging() {
            LoggingConfig logging;

            const auto env = load_value("LOG_ENV", "dev");
            if (env == "prod") {
                logging.env = LogEnvironment::prod;
                logging.level = spdlog::level::info;
                logging.format = "json";
                logging.text_color = false;
            }
            else if (env != "dev") {
                throw std::runtime_error("LOG_ENV must be dev or prod");
            }

            const auto level = load_value("LOG_LEVEL", "");
            if (!level.empty()) {
                logging.level = parse_level(level);
            }
            logging.format = load_value("LOG_FORMAT", logging.format);

            const auto color = load_value("LOG_COLOR", "");
            if (color == "true" || color == "1") {
                logging.text_color = true;
            }
            else if (color == "false" || color == "0") {
                logging.text_color = false;
            }
            else if (!color.empty()) {
                throw std::runtime_error("LOG_COLOR must be true, false, 1 or 0");
            }

            return logging;
        }
    }

    Config Config::load() {
        Config config;

        auto& server = config.server;
        server.host = load_value("SERVER_HOST", server.host);
        server.port = load_number("SERVER_PORT", server.port);
        server.io_threads = load_number("SERVER_IO_THREADS", server.io_threads);
        server.cors_origin = load_value("SERVER_CORS_ORIGIN", "");

        auto& db = config.database;
        db.host = load_value("POSTGRES_HOST", db.host);
        db.port = load_number("POSTGRES_PORT", db.port);
        db.name = load_value("POSTGRES_DB", db.name);
        db.user = required_value("POSTGRES_USER");
        db.password = required_value("POSTGRES_PASSWORD");
        db.pool_size = load_number("POSTGRES_POOL_SIZE", db.pool_size);
        db.queue_size = load_number("POSTGRES_QUEUE_SIZE", db.queue_size);
        db.timeout = std::chrono::milliseconds{
            load_number("POSTGRES_TIMEOUT_MS", db.timeout.count())
        };
        db.connect_timeout = std::chrono::seconds{
            load_number("POSTGRES_CONNECT_TIMEOUT", db.connect_timeout.count())
        };

        config.logging = load_logging();

        config.execution.worker_threads = load_number("WORKER_THREADS", config.execution.worker_threads);

        config.execution.market_queue_size =
            load_number("MARKET_QUEUE_SIZE", config.execution.market_queue_size);
        config.execution.market_queue_timeout = std::chrono::milliseconds{
            load_number("MARKET_QUEUE_TIMEOUT_MS", config.execution.market_queue_timeout.count())
        };

        config.auth = load_auth();

        config.validate();

        return config;
    }

    void Config::validate() const {
        std::string_view origin = server.cors_origin;
        if (origin.empty()) {
            throw std::runtime_error("Set SERVER_CORS_ORIGIN to the trusted frontend origin");
        }
        if (origin.starts_with("https://")) {
            origin.remove_prefix(8);
        }
        else if (origin.starts_with("http://")) {
            origin.remove_prefix(7);
        }
        else {
            throw std::runtime_error("SERVER_CORS_ORIGIN must start with http:// or https://");
        }
        constexpr std::string_view host_chars =
            "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789.-:[]";
        if (origin.empty() || origin.find_first_not_of(host_chars) != std::string_view::npos) {
            throw std::runtime_error(
                "SERVER_CORS_ORIGIN must contain only a host and optional port"
            );
        }
        if (logging.format != "text" && logging.format != "json") {
            throw std::runtime_error("LOG_FORMAT must be text or json");
        }
        if (auth.refresh_ttl.count() > std::numeric_limits<int>::max()) {
            throw std::runtime_error("AUTH_REFRESH_TTL exceeds cookie Max-Age range");
        }
        if (auth.refresh_ttl <= auth.access_ttl) {
            throw std::runtime_error("AUTH_REFRESH_TTL must be greater than AUTH_ACCESS_TTL");
        }
        if (auth.password_max_in_flight > maxPasswordOperations) {
            throw std::runtime_error("AUTH_PASSWORD_MAX_IN_FLIGHT must not exceed 16");
        }
    }
}
