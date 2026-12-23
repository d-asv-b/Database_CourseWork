#include "registration_service.hpp"

#include <algorithm>
#include <array>
#include <memory>
#include <regex>
#include <stdexcept>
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

        bool validate(RegistrationInput& input) {
            trim(input.email);
            trim(input.name);
            std::ranges::transform(input.email, input.email.begin(), [](char c) {
                return c >= 'A' && c <= 'Z' ? static_cast<char>(c + ('a' - 'A')) : c;
            });

            static const std::regex emailFormat(
                R"([a-z0-9_+%-]+(\.[a-z0-9_+%-]+)*@[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+)"
            );
            const auto separator = input.email.find('@');
            return input.email.size() <= 256 && separator <= 64 &&
                   std::regex_match(input.email, emailFormat) && !input.name.empty() &&
                   input.name.size() <= 128 &&
                   std::ranges::none_of(
                       input.name,
                       [](unsigned char c) { return c < 32 || c == 127; }
                   ) &&
                   input.password.size() >= 15 && input.password.size() <= 128;
        }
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
        database::IdentityRepository::RegistrationCompletion done
    ) {
        if (!validate(input)) {
            done(std::unexpected(database::Status::Constraint));
            return;
        }
        if (!_slots.try_acquire()) {
            done(std::unexpected(database::Status::Overloaded));
            return;
        }

        try {
            _worker.runTaskInQueue(
                [this, input = std::move(input), done = std::move(done)]() mutable {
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
                        done(std::unexpected(database::Status::Internal));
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
