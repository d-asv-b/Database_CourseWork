#pragma once

#include "identity/registration_service.hpp"

#include <drogon/HttpRequest.h>
#include <drogon/HttpResponse.h>

namespace exchange::server {
    drogon::HttpResponsePtr registrationError(
        const drogon::HttpRequestPtr& request,
        const identity::RegistrationFailure& failure
    );

    void registerIdentityRoute(identity::RegistrationService& service);
}
