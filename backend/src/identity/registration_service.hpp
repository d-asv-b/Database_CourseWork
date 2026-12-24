#pragma once

#include "db/identity_repository.hpp"
#include "identity/password_hasher.hpp"
#include "identity/registration_input.hpp"

#include <cstddef>
#include <expected>
#include <functional>
#include <memory>
#include <semaphore>
#include <variant>

namespace exchange::identity {
    enum class RegistrationError {
        InvalidInput,
        Overloaded,
        HashingFailed
    };

    using RegistrationFailure = std::variant<RegistrationError, database::Status>;
    using RegistrationResult = std::expected<types::UserId, RegistrationFailure>;
    using RegistrationCompletion = std::function<void(RegistrationResult)>;

    class RegistrationService {
        private:
            // Слот живёт до ответа БД и может пережить очередь хеширования при остановке.
            using QueueSlots = std::counting_semaphore<16>;
            database::IdentityRepository& _repository;
            std::shared_ptr<PasswordHasher> _hasher;
            std::shared_ptr<QueueSlots> _slots;

        public:
            explicit RegistrationService(
                database::IdentityRepository& repository,
                std::ptrdiff_t maxInFlight = 16
            );
            RegistrationService(
                database::IdentityRepository& repository,
                std::shared_ptr<PasswordHasher> hasher,
                std::ptrdiff_t maxInFlight = 16
            );
            ~RegistrationService();
            RegistrationService(const RegistrationService&) = delete;
            RegistrationService& operator=(const RegistrationService&) = delete;

            void registerUser(RegistrationInput input, RegistrationCompletion done);
    };
}
