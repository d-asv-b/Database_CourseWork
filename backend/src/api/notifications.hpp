#pragma once

#include "app/config.hpp"
#include "identity/session_service.hpp"

#include <thread>

namespace exchange::server {
    std::jthread registerNotifications(
        const app::Config& config,
        identity::SessionService& sessions
    );
}
