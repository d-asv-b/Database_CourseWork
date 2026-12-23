#pragma once

#include "db/identity_repository.hpp"

#include <expected>
#include <functional>
#include <semaphore>
#include <string>
#include <variant>

#include <trantor/utils/SerialTaskQueue.h>

namespace exchange::identity {
    struct RegistrationInput {
            std::string email;
            std::string name;
            std::string password;
    };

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
            // Argon2 работает в одном потоке. Очередь ограничивает число паролей в памяти.
            using QueueSlots = std::counting_semaphore<16>;

            database::IdentityRepository& _repository;

            QueueSlots _slots{16};
            trantor::SerialTaskQueue _worker{"registration"};

        public:
            explicit RegistrationService(database::IdentityRepository& repository);
            ~RegistrationService();

            void registerUser(RegistrationInput input, RegistrationCompletion done);
    };
}
