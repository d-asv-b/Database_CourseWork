#pragma once

#include "db/identity_repository.hpp"
#include "identity/registration_input.hpp"

#include <cstddef>
#include <memory>
#include <semaphore>

#include <trantor/utils/SerialTaskQueue.h>

namespace exchange::identity {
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

            void registerUser(
                RegistrationInput input,
                database::IdentityRepository::RegistrationCompletion done
            );
    };
}
