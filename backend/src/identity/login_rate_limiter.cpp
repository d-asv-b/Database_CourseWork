#include "login_rate_limiter.hpp"

namespace exchange::identity {
    LoginRateLimiter::LoginRateLimiter(const app::AuthConfig& config)
        : _window(config.login_window),
          _ipLimit(config.login_ip_limit),
          _emailLimit(config.login_email_limit) {}

    std::chrono::seconds LoginRateLimiter::retryAfter(
        const std::string& ip,
        const std::string& email,
        Clock::time_point now
    ) {
        std::lock_guard lock(_mutex);

        if (now >= _expires) {
            _peers.clear();
            _emails.clear();
            _expires = now + _window;
        }

        // Ограничиваем память даже при постоянной смене адресов и логинов.
        const auto consume = [](Counts& counts, const std::string& key, std::size_t limit) {
            constexpr std::size_t maxKeys = 16384;
            if (counts.size() >= maxKeys && !counts.contains(key)) {
                return false;
            }

            auto& count = counts[key];
            if (count >= limit) {
                return false;
            }

            ++count;

            return true;
        };

        if (
            !consume(_peers, ip, _ipLimit) ||
            !consume(_emails, email, _emailLimit)
        ) {
            return std::chrono::ceil<std::chrono::seconds>(_expires - now);
        }

        return std::chrono::seconds::zero();
    }
}
