#pragma once

namespace exchange::identity {
    class RegistrationService;
}

namespace exchange::server {
    void registerIdentityRoute(identity::RegistrationService& service);
}
