#include "registration_input.hpp"

#include "identity/email.hpp"

#include <cstddef>
#include <cstdint>
#include <optional>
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

        std::optional<std::size_t> countCodePoints(std::string_view text, bool allowControls) {
            std::size_t count = 0;
            while (!text.empty()) {
                const auto lead = static_cast<unsigned char>(text.front());
                std::uint32_t codePoint = lead;
                std::uint32_t minimum = 0;
                std::size_t width = 1;
                if (lead >= 0xc2 && lead <= 0xdf) {
                    codePoint = lead & 0x1f;
                    minimum = 0x80;
                    width = 2;
                }
                else if (lead >= 0xe0 && lead <= 0xef) {
                    codePoint = lead & 0x0f;
                    minimum = 0x800;
                    width = 3;
                }
                else if (lead >= 0xf0 && lead <= 0xf4) {
                    codePoint = lead & 0x07;
                    minimum = 0x10000;
                    width = 4;
                }
                else if (lead >= 0x80) {
                    return std::nullopt;
                }
                if (text.size() < width) {
                    return std::nullopt;
                }
                for (std::size_t i = 1; i < width; ++i) {
                    const auto byte = static_cast<unsigned char>(text[i]);
                    if ((byte & 0xc0) != 0x80) {
                        return std::nullopt;
                    }
                    codePoint = (codePoint << 6) | (byte & 0x3f);
                }
                if (codePoint < minimum || codePoint > 0x10ffff ||
                    (codePoint >= 0xd800 && codePoint <= 0xdfff) ||
                    (!allowControls &&
                     (codePoint < 32 || (codePoint >= 127 && codePoint <= 159)))) {
                    return std::nullopt;
                }
                text.remove_prefix(width);
                ++count;
            }
            return count;
        }

        bool isValidName(std::string_view name) {
            constexpr std::size_t maxNameLength = 128;
            const auto length = countCodePoints(name, false);
            return length && *length >= 1 && *length <= maxNameLength;
        }

        bool isValidPassword(std::string_view password) {
            constexpr std::size_t minPasswordLength = 15;
            constexpr std::size_t maxPasswordLength = 128;
            const auto length = countCodePoints(password, true);
            return length && *length >= minPasswordLength && *length <= maxPasswordLength;
        }
    }

    bool normalizeRegistration(RegistrationInput& input) {
        trim(input.name);
        return normalizeEmail(input.email) && isValidName(input.name) &&
               isValidPassword(input.password.view());
    }
}
