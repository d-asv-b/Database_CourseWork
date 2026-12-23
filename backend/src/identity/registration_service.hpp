#pragma once

#include "db/identity_repository.hpp"
#include "identity/registration_input.hpp"

#include <cstddef>
#include <expected>
#include <functional>
#include <memory>
#include <semaphore>
#include <variant>

#include <trantor/utils/SerialTaskQueue.h>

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
            std::shared_ptr<QueueSlots> _slots;
            trantor::SerialTaskQueue _worker{"registration"};

        public:
            explicit RegistrationService(
                database::IdentityRepository& repository,
                std::ptrdiff_t maxInFlight = 16
            );
            ~RegistrationService();

            void registerUser(RegistrationInput input, RegistrationCompletion done);
    };
}
