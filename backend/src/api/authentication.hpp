#pragma once

#include "app/config.hpp"
#include "identity/authentication_service.hpp"
#include "identity/session_service.hpp"

#include <chrono>

namespace exchange::server {
    void registerAuthenticationRoutes(
        identity::AuthenticationService& login,
        identity::SessionService& sessions,
        const app::ServerConfig& config,
        bool secureCookie,
        std::chrono::seconds refreshTtl
    );
}
