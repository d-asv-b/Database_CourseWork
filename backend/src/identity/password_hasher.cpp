#include "password_hasher.hpp"

#include "app/metrics.hpp"

#include <array>
#include <memory>
#include <stdexcept>
#include <string_view>
#include <utility>

#include <sodium.h>

namespace exchange::identity {
    namespace {
        std::ptrdiff_t checkedCapacity(std::ptrdiff_t capacity) {
            if (capacity < 1 || capacity > 16) {
                throw std::invalid_argument("Password hashing capacity must be between 1 and 16");
            }
            return capacity;
        }

        PasswordHashResult argon2idHash(std::string_view password) {
            std::array<char, crypto_pwhash_argon2id_STRBYTES> hash{};
            if (crypto_pwhash_argon2id_str(
                    hash.data(),
                    password.empty() ? "" : password.data(),
                    password.size(),
                    crypto_pwhash_argon2id_OPSLIMIT_INTERACTIVE,
                    crypto_pwhash_argon2id_MEMLIMIT_INTERACTIVE
                ) != 0) {
                return std::unexpected(PasswordHashError::HashingFailed);
            }
            return std::string(hash.data());
        }

        std::string makeDummyHash() {
            if (sodium_init() < 0) {
                throw std::runtime_error("Failed to initialize password hashing");
            }
            // Соль генерирует libsodium. Совпадение с контрольным хешем не даёт доступа.
            auto hash = argon2idHash("dummy password for unknown users");
            if (!hash) {
                throw std::runtime_error("Failed to create dummy password hash");
            }
            return std::move(*hash);
        }
    }

    PasswordHasher::PasswordHasher(std::ptrdiff_t maxInFlight)
        : _slots(checkedCapacity(maxInFlight)), _dummyHash(makeDummyHash()) {}

    PasswordHasher::~PasswordHasher() {
        waitForTasks();
    }

    void PasswordHasher::waitForTasks() {
        _worker.waitAllTasksFinished();
    }

    template <class Result, class Operation>
    void PasswordHasher::submit(
        Password password,
        Operation operation,
        std::function<void(Result)> done
    ) {
        if (!_slots.try_acquire()) {
            password.clear();
            done(std::unexpected(PasswordHashError::Overloaded));
            return;
        }

        auto slot =
            std::shared_ptr<QueueSlots>(&_slots, [](QueueSlots* slots) { slots->release(); });
        _worker.runTaskInQueue([id = metrics::correlationId(),
                                slot = std::move(slot),
                                password = std::make_shared<Password>(std::move(password)),
                                operation = std::move(operation),
                                done = std::move(done)]() mutable {
            metrics::Trace trace(id);
            auto result = operation(password->view());
            password->clear();
            slot.reset();
            done(std::move(result));
        });
    }

    void PasswordHasher::hash(Password password, std::function<void(PasswordHashResult)> done) {
        submit(std::move(password), argon2idHash, std::move(done));
    }

    void PasswordHasher::verify(
        Password password,
        std::optional<std::string> encodedHash,
        std::function<void(PasswordVerifyResult)> done
    ) {
        submit(
            std::move(password),
            [this, encodedHash = std::move(encodedHash)](std::string_view password)
                -> PasswordVerifyResult {
                const auto& hash = encodedHash ? *encodedHash : _dummyHash;
                if (hash.find('\0') != std::string::npos) {
                    return false;
                }
                const auto matches = crypto_pwhash_argon2id_str_verify(
                    hash.c_str(),
                    password.empty() ? "" : password.data(),
                    password.size()
                );
                return encodedHash.has_value() && matches == 0;
            },
            std::move(done)
        );
    }
}
