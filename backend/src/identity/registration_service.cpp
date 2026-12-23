#include "registration_service.hpp"

#include <array>
#include <stdexcept>
#include <utility>

#include <sodium.h>

namespace exchange::identity {
    RegistrationService::RegistrationService(
        database::IdentityRepository& repository,
        std::ptrdiff_t maxInFlight
    )
        : _repository(repository) {
        if (maxInFlight < 1 || maxInFlight > 16) {
            throw std::invalid_argument("Registration concurrency must be between 1 and 16");
        }
        _slots = std::make_shared<QueueSlots>(maxInFlight);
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
        if (!normalizeRegistration(input)) {
            input.password.clear();
            done(std::unexpected(database::Status::Constraint));
            return;
        }
        if (!_slots->try_acquire()) {
            input.password.clear();
            done(std::unexpected(database::Status::Overloaded));
            return;
        }

        auto slot = std::shared_ptr<QueueSlots>(_slots.get(), [slots = _slots](QueueSlots*) {
            slots->release();
        });
        auto complete = [slot = std::move(slot), done = std::move(done)](
                            database::IdentityRepository::RegistrationResult result
                        ) mutable {
            slot.reset();
            done(std::move(result));
        };
        _worker.runTaskInQueue([this,
                                input = std::make_shared<RegistrationInput>(std::move(input)),
                                complete = std::move(complete)]() mutable {
            std::array<char, crypto_pwhash_STRBYTES> hash{};
            const auto password = input->password.view();
            const auto hashed = crypto_pwhash_str_alg(
                hash.data(),
                password.data(),
                password.size(),
                crypto_pwhash_OPSLIMIT_INTERACTIVE,
                crypto_pwhash_MEMLIMIT_INTERACTIVE,
                crypto_pwhash_ALG_ARGON2ID13
            );
            input->password.clear();

            if (hashed != 0) {
                complete(std::unexpected(database::Status::Internal));
                return;
            }
            _repository.createTrader(
                std::move(input->email),
                std::move(input->name),
                hash.data(),
                std::move(complete)
            );
        });
    }
}
