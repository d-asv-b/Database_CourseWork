#include "registration_service.hpp"

#include <stdexcept>
#include <utility>

namespace exchange::identity {
    RegistrationService::RegistrationService(
        database::IdentityRepository& repository,
        std::ptrdiff_t maxInFlight
    )
        : RegistrationService(
              repository,
              std::make_shared<PasswordHasher>(maxInFlight),
              maxInFlight
          ) {}

    RegistrationService::RegistrationService(
        database::IdentityRepository& repository,
        std::shared_ptr<PasswordHasher> hasher,
        std::ptrdiff_t maxInFlight
    )
        : _repository(repository), _hasher(std::move(hasher)) {
        if (maxInFlight < 1 || maxInFlight > 16) {
            throw std::invalid_argument("Registration concurrency must be between 1 and 16");
        }
        if (!_hasher) {
            throw std::invalid_argument("Registration requires a password hasher");
        }
        _slots = std::make_shared<QueueSlots>(maxInFlight);
    }

    RegistrationService::~RegistrationService() {
        _hasher->waitForTasks();
    }

    void RegistrationService::registerUser(RegistrationInput input, RegistrationCompletion done) {
        if (!normalizeRegistration(input)) {
            input.password.clear();
            done(std::unexpected(RegistrationError::InvalidInput));
            return;
        }
        if (!_slots->try_acquire()) {
            input.password.clear();
            done(std::unexpected(RegistrationError::Overloaded));
            return;
        }

        auto slot = std::shared_ptr<QueueSlots>(_slots.get(), [slots = _slots](QueueSlots*) {
            slots->release();
        });
        auto complete = [slot = std::move(slot),
                         done = std::move(done)](RegistrationResult result) mutable {
            slot.reset();
            done(std::move(result));
        };
        _hasher->hash(
            std::move(input.password),
            [this,
             email = std::move(input.email),
             name = std::move(input.name),
             complete = std::move(complete)](PasswordHashResult result) mutable {
                if (!result) {
                    const auto error = result.error() == PasswordHashError::Overloaded
                                           ? RegistrationError::Overloaded
                                           : RegistrationError::HashingFailed;
                    complete(std::unexpected(error));
                    return;
                }
                _repository.createTrader(
                    std::move(email),
                    std::move(name),
                    std::move(*result),
                    std::move(complete)
                );
            }
        );
    }
}
