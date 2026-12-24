#pragma once

#include "app/config.hpp"
#include "identity/authentication_service.hpp"
#include "identity/session_service.hpp"

namespace exchange::server {
    void registerAuthenticationRoutes(
        identity::AuthenticationService& login,
        identity::SessionService& sessions,
        const app::ServerConfig& config,
        bool secureCookie
    );
}
