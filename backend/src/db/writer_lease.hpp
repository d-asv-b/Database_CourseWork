#pragma once

#include "app/config.hpp"

#include <atomic>
#include <string>
#include <thread>

namespace exchange::database {
    class Transaction;

    class WriterLease {
        private:
            app::DatabaseConfig _config;
            int _pid{};
            std::string _backendStart;
            std::atomic<bool> _active{false};
            std::jthread _monitor;

            void markLost();

        public:
            explicit WriterLease(const app::DatabaseConfig& config);

            // Захватывается при запуске, до подключения пула. После потери не восстанавливается.
            void acquire();
            [[nodiscard]]
            bool active() const noexcept;
            [[nodiscard]]
            bool fence(Transaction& tx);
    };
}
