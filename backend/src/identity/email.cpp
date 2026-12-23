#include "email.hpp"

#include <algorithm>
#include <cstddef>
#include <optional>
#include <string_view>
#include <utility>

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

        bool asciiAlnum(char c) {
            return (c >= 'a' && c <= 'z') || (c >= '0' && c <= '9');
        }

        bool dotAtom(std::string_view local) {
            constexpr std::string_view atextSymbols = "!#$%&'*+-/=?^_`{|}~";
            return !local.empty() && !local.starts_with('.') && !local.ends_with('.') &&
                   local.find("..") == std::string_view::npos &&
                   std::ranges::all_of(local, [atextSymbols](char c) {
                       return asciiAlnum(c) || c == '.' ||
                              atextSymbols.find(c) != std::string_view::npos;
                   });
        }

        std::optional<std::string> mailboxLocalPart(std::string_view local) {
            if (dotAtom(local)) {
                return std::string(local);
            }
            if (local.size() < 2 || !local.starts_with('"') || !local.ends_with('"')) {
                return std::nullopt;
            }
            std::string value;
            for (std::size_t i = 1; i + 1 < local.size(); ++i) {
                char c = local[i];
                if (c == '\\' && i + 2 < local.size()) {
                    c = local[++i];
                }
                else if (c == '"' || c == '\\') {
                    return std::nullopt;
                }
                if (c < ' ' || c > '~') {
                    return std::nullopt;
                }
                value += c;
            }
            // Эквивалентные кавычки и экранирование не должны обходить UNIQUE.
            if (dotAtom(value)) {
                return value;
            }
            std::string quoted = "\"";
            for (const char c : value) {
                if (c == '"' || c == '\\') {
                    quoted += '\\';
                }
                quoted += c;
            }
            return quoted + '"';
        }

        bool validDomain(std::string_view domain) {
            if (domain.size() > 253 || domain.find('.') == std::string_view::npos ||
                domain.ends_with('.')) {
                return false;
            }
            while (!domain.empty()) {
                const auto dot = domain.find('.');
                const auto label = domain.substr(0, dot);
                if (label.empty() || label.size() > 63 || !asciiAlnum(label.front()) ||
                    !asciiAlnum(label.back()) ||
                    !std::ranges::all_of(label, [](char c) { return asciiAlnum(c) || c == '-'; })) {
                    return false;
                }
                if (dot == std::string_view::npos) {
                    return true;
                }
                domain.remove_prefix(dot + 1);
            }
            return false;
        }
    }

    bool normalizeEmail(std::string& email) {
        constexpr std::size_t maxEmailBytes = 254;
        constexpr std::size_t maxLocalPartBytes = 64;

        trim(email);
        std::ranges::transform(email, email.begin(), [](char c) {
            return c >= 'A' && c <= 'Z' ? static_cast<char>(c + ('a' - 'A')) : c;
        });
        const auto separator = email.rfind('@');
        if (email.size() > maxEmailBytes || separator > maxLocalPartBytes) {
            return false;
        }
        const std::string_view address = email;
        const auto domain = address.substr(separator + 1);
        auto local = mailboxLocalPart(address.substr(0, separator));
        if (!local || !validDomain(domain)) {
            return false;
        }
        std::string canonical = *local + '@';
        canonical += domain;
        email = std::move(canonical);
        return true;
    }
}
