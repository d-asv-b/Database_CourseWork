#include "token.hpp"

#include <array>
#include <cstddef>
#include <stdexcept>

#include <sodium.h>

namespace exchange::identity {
    namespace {
        constexpr std::size_t tokenBytes = 32;
        constexpr auto tokenEncoding = sodium_base64_VARIANT_URLSAFE_NO_PADDING;
        constexpr auto tokenBufferSize = sodium_base64_ENCODED_LEN(tokenBytes, tokenEncoding);
        constexpr std::size_t digestBytes = 32;

        void initializeSodium() {
            static const auto status = sodium_init();
            if (status < 0) {
                throw std::runtime_error("Failed to initialize session tokens");
            }
        }
    }

    struct Token::Storage {
            std::array<char, tokenBufferSize> encoded{};

            ~Storage() {
                sodium_memzero(encoded.data(), encoded.size());
            }
    };

    Token::Token() : _storage(std::make_unique<Storage>()) {}
    Token::~Token() = default;
    Token::Token(Token&&) noexcept = default;
    Token& Token::operator=(Token&&) noexcept = default;

    Token Token::generate() {
        initializeSodium();
        Token token;
        std::array<unsigned char, tokenBytes> random;
        randombytes_buf(random.data(), random.size());
        auto& encoded = token._storage->encoded;
        sodium_bin2base64(
            encoded.data(),
            encoded.size(),
            random.data(),
            random.size(),
            tokenEncoding
        );

        sodium_memzero(random.data(), random.size());

        return token;
    }

    bool Token::valid(std::string_view value) noexcept {
        if (value.size() != tokenBufferSize - 1) {
            return false;
        }

        std::array<unsigned char, tokenBytes> decoded;
        std::size_t decodedSize{};
        const auto status = sodium_base642bin(
            decoded.data(),
            decoded.size(),
            value.data(),
            value.size(),
            nullptr,
            &decodedSize,
            nullptr,
            tokenEncoding
        );

        sodium_memzero(decoded.data(), decoded.size());

        return status == 0 && decodedSize == tokenBytes;
    }

    std::string Token::hash(std::string_view value) {
        initializeSodium();
        std::array<unsigned char, digestBytes> digest;
        const auto status = crypto_generichash(
            digest.data(),
            digest.size(),
            reinterpret_cast<const unsigned char*>(value.data()),
            value.size(),
            nullptr,
            0
        );

        if (status != 0) {
            throw std::runtime_error("Failed to hash session token");
        }

        std::array<char, digestBytes * 2 + 1> hex;
        sodium_bin2hex(hex.data(), hex.size(), digest.data(), digest.size());

        return {hex.data(), hex.size() - 1};
    }

    std::string_view Token::view() const noexcept {
        if (!_storage) {
            return {};
        }

        return {_storage->encoded.data(), tokenBufferSize - 1};
    }
}
