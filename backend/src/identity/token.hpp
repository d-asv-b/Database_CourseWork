#pragma once

#include <memory>
#include <string>
#include <string_view>

namespace exchange::identity {
    class Token {
        private:
            struct Storage;
            std::unique_ptr<Storage> _storage;

            Token();

        public:
            ~Token();
            Token(Token&&) noexcept;
            Token& operator=(Token&&) noexcept;

            [[nodiscard]]
            static Token generate();

            [[nodiscard]]
            static bool valid(std::string_view value) noexcept;

            // Хеширует текстовое представление токена и возвращает hex в нижнем регистре.
            [[nodiscard]]
            static std::string hash(std::string_view value);

            // Представление требует живого владельца. После перемещения исходный токен пуст.
            [[nodiscard]]
            std::string_view view() const noexcept;
    };
}
