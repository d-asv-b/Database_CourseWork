#pragma once

#include <cstddef>
#include <cstdint>
#include <optional>
#include <string_view>

namespace exchange::conversion {
    inline std::optional<std::size_t> countCodePoints(std::string_view text, bool allowControls) {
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

            const bool isSurrogate = codePoint >= 0xd800 && codePoint <= 0xdfff;
            const bool isControl = codePoint < 32 || (codePoint >= 127 && codePoint <= 159);

            if (codePoint < minimum || codePoint > 0x10ffff || isSurrogate ||
                (!allowControls && isControl)) {
                return std::nullopt;
            }

            text.remove_prefix(width);
            ++count;
        }

        return count;
    }
}
