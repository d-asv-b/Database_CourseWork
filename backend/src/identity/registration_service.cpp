#include "registration_service.hpp"

#include "registration_validation.hpp"

#include <algorithm>
#include <array>
#include <cstddef>
#include <memory>
#include <regex>
#include <stdexcept>
#include <string>
#include <string_view>
#include <utility>

#include <sodium.h>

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

        void normalizeEmail(std::string& email) {
            trim(email);
            std::ranges::transform(email, email.begin(), [](char c) {
                return c >= 'A' && c <= 'Z' ? static_cast<char>(c + ('a' - 'A')) : c;
            });
        }

        bool isValidEmail(const std::string& email) {
            constexpr std::size_t maxEmailBytes = 256;
            constexpr std::size_t maxLocalPartBytes = 64;
            static const std::regex emailFormat(
                R"([a-z0-9_+%-]+(\.[a-z0-9_+%-]+)*@[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+)"
            );

            return
                email.size() <= maxEmailBytes &&
                email.find('@') <= maxLocalPartBytes &&
                std::regex_match(email, emailFormat);
        }

        bool isValidName(std::string_view name) {
            constexpr std::size_t maxNameBytes = 128;

            return
                !name.empty() &&
                name.size() <= maxNameBytes &&
                std::ranges::none_of(
                    name,
                    [](unsigned char c) { return c < 32 || c == 127; }
                );
        }

        bool isValidPassword(std::string_view password) {
            constexpr std::size_t minPasswordBytes = 15;
            constexpr std::size_t maxPasswordBytes = 128;

            return
                password.size() >= minPasswordBytes &&
                password.size() <= maxPasswordBytes;
        }
    }

    bool detail::normalizeAndValidate(RegistrationInput& input) {
        normalizeEmail(input.email);
        trim(input.name);

        return isValidEmail(input.email) && isValidName(input.name) && isValidPassword(input.password);
    }

    RegistrationService::RegistrationService(database::IdentityRepository& repository)
        : _repository(repository) {
        if (sodium_init() < 0) {
            throw std::runtime_error("Failed to initialize password hashing");
        }
    }

    RegistrationService::~RegistrationService() {
        _worker.waitAllTasksFinished();
    }

    void RegistrationService::registerUser(
        RegistrationInput input,
        RegistrationCompletion done
    ) {
        if (!detail::normalizeAndValidate(input)) {
            done(std::unexpected(RegistrationError::InvalidInput));
            return;
        }

        if (!_slots.try_acquire()) {
            done(std::unexpected(RegistrationError::Overloaded));
            return;
        }

        try {
            _worker.runTaskInQueue(
                [
                    this,
                    input = std::move(input),
                    done = std::move(done)
                ]() mutable {
                    const auto release = [](QueueSlots* slots) {
                        slots->release();
                    };
                    const std::unique_ptr<QueueSlots, decltype(release)> slot(&_slots, release);
                    std::array<char, crypto_pwhash_STRBYTES> hash{};

                    const auto hashed = crypto_pwhash_str_alg(
                        hash.data(),
                        input.password.data(),
                        input.password.size(),
                        crypto_pwhash_OPSLIMIT_INTERACTIVE,
                        crypto_pwhash_MEMLIMIT_INTERACTIVE,
                        crypto_pwhash_ALG_ARGON2ID13
                    );
                    sodium_memzero(input.password.data(), input.password.size());

                    if (hashed != 0) {
                        done(std::unexpected(RegistrationError::HashingFailed));
                        return;
                    }

                    _repository.createTrader(
                        std::move(input.email),
                        std::move(input.name),
                        hash.data(),
                        std::move(done)
                    );
                }
            );
        }
        catch (...) {
            _slots.release();
            throw;
        }
    }
}
