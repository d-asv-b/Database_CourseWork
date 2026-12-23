#include "registration.hpp"

#include "api/http.hpp"

#include <variant>

namespace exchange::server {
    drogon::HttpResponsePtr registrationError(
        const drogon::HttpRequestPtr& request,
        const identity::RegistrationFailure& failure
    ) {
        if (const auto* status = std::get_if<database::Status>(&failure)) {
            return http::database_error(request, *status);
        }

        using identity::RegistrationError;
        switch (std::get<RegistrationError>(failure)) {
            case RegistrationError::InvalidInput:
                return http::error(
                    request,
                    drogon::k422UnprocessableEntity,
                    "INVALID_REGISTRATION",
                    "Invalid email, name or password."
                );
            case RegistrationError::Overloaded:
                return http::error(
                    request,
                    drogon::k503ServiceUnavailable,
                    "REGISTRATION_OVERLOADED",
                    "Registration queue is full."
                );
            case RegistrationError::HashingFailed:
                break;
        }
        return http::error(
            request,
            drogon::k500InternalServerError,
            "INTERNAL_ERROR",
            "Internal server error."
        );
    }
}
