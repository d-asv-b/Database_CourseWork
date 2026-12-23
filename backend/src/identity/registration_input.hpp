#pragma once

#include "identity/password.hpp"

#include <string>

namespace exchange::identity {
    struct RegistrationInput {
            std::string email;
            std::string name;
            Password password;
    };

    // Проверяет UTF-8 и длину по кодовым точкам. Email хранится в каноническом ASCII.
    bool normalizeRegistration(RegistrationInput& input);
}
