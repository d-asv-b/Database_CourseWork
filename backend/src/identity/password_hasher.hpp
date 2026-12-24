#pragma once

#include "identity/password.hpp"

#include <cstddef>
#include <expected>
#include <functional>
#include <optional>
#include <semaphore>
#include <string>

#include <trantor/utils/SerialTaskQueue.h>

namespace exchange::identity {
    enum class PasswordHashError {
        Overloaded,
        HashingFailed
    };

    using PasswordHashResult = std::expected<std::string, PasswordHashError>;
    using PasswordVerifyResult = std::expected<bool, PasswordHashError>;

    class PasswordHasher {
        private:
            using QueueSlots = std::counting_semaphore<16>;
            QueueSlots _slots;
            std::string _dummyHash;
            trantor::SerialTaskQueue _worker{"password-hashing"};

            template <class Result, class Operation>
            void submit(Password password, Operation operation, std::function<void(Result)> done);

        public:
            explicit PasswordHasher(std::ptrdiff_t maxInFlight = 16);
            ~PasswordHasher();

            // При переполнении очереди вызывает обработчик сразу, иначе на рабочем потоке.
            void hash(Password password, std::function<void(PasswordHashResult)> done);

            // Для неизвестного пользователя проверяет контрольный хеш и возвращает false.
            void verify(
                Password password,
                std::optional<std::string> encodedHash,
                std::function<void(PasswordVerifyResult)> done
            );

            // Вызывается вне рабочего потока после прекращения приёма новых задач.
            void waitForTasks();
    };
}
