#include "password.hpp"

#include <algorithm>
#include <vector>

#include <sodium.h>

namespace exchange::identity {
    struct Password::Storage {
            std::vector<char> bytes;

            explicit Storage(std::string_view value) : bytes(value.size()) {
                std::ranges::copy(value, bytes.begin());
            }

            ~Storage() {
                if (!bytes.empty()) {
                    sodium_memzero(bytes.data(), bytes.size());
                }
            }
    };

    Password::Password(std::string_view value) : _storage(std::make_unique<Storage>(value)) {}
    Password::~Password() = default;
    Password::Password(Password&&) noexcept = default;
    Password& Password::operator=(Password&&) noexcept = default;

    std::string_view Password::view() const noexcept {
        if (!_storage || _storage->bytes.empty()) {
            return {};
        }
        return {_storage->bytes.data(), _storage->bytes.size()};
    }

    void Password::clear() noexcept {
        _storage.reset();
    }
}
