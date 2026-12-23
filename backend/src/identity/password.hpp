#pragma once

#include <memory>
#include <string_view>

namespace exchange::identity {
    class Password {
        private:
            struct Storage;
            std::unique_ptr<Storage> _storage;

        public:
            explicit Password(std::string_view value);
            ~Password();
            Password(Password&&) noexcept;
            Password& operator=(Password&&) noexcept;

            [[nodiscard]]
            std::string_view view() const noexcept;
            void clear() noexcept;
    };
}
