#pragma once

#include "app/config.hpp"

#include <chrono>
#include <cstddef>
#include <mutex>
#include <string>
#include <unordered_map>

namespace exchange::identity {
    class LoginRateLimiter {
        private:
            using Clock = std::chrono::steady_clock;
            using Counts = std::unordered_map<std::string, std::size_t>;
            std::mutex _mutex;
            Counts _peers;
            Counts _emails;
            Clock::time_point _expires{};
            std::chrono::seconds _window;
            std::size_t _ipLimit;
            std::size_t _emailLimit;

        public:
            explicit LoginRateLimiter(const app::AuthConfig& config);
            std::chrono::seconds retryAfter(
                const std::string& ip,
                const std::string& email,
                Clock::time_point now = Clock::now()
            );
    };
}
