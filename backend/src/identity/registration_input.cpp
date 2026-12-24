#include "registration_input.hpp"

#include "conversion/utf8.hpp"
#include "identity/email.hpp"

#include <cstddef>
#include <string_view>

namespace exchange::identity {
    namespace {
        void trim(std::string& value) {
            constexpr std::string_view spaces = " \t\r\n\f\v";
            const auto first = value.find_first_not_of(spaces);
            if (first == std::string::npos) {
                value.clear();
                return;
            }
            value.erase(value.find_last_not_of(spaces) + 1);
            value.erase(0, first);
        }

        bool isValidName(std::string_view name) {
            constexpr std::size_t maxNameLength = 128;
            const auto length = conversion::countCodePoints(name, false);
            return length && *length >= 1 && *length <= maxNameLength;
        }

        bool isValidPassword(std::string_view password) {
            constexpr std::size_t minPasswordLength = 15;
            constexpr std::size_t maxPasswordLength = 128;
            const auto length = conversion::countCodePoints(password, true);
            return length && *length >= minPasswordLength && *length <= maxPasswordLength;
        }
    }

    bool normalizeRegistration(RegistrationInput& input) {
        trim(input.name);
        return normalizeEmail(input.email) && isValidName(input.name) &&
               isValidPassword(input.password.view());
    }
}
