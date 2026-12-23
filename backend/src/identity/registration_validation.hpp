#pragma once

namespace exchange::identity {
    struct RegistrationInput;

    namespace detail {
        bool normalizeAndValidate(RegistrationInput& input);
    }
}
