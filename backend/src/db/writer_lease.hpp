#pragma once

#include "app/config.hpp"

#include <atomic>
#include <stop_token>
#include <string>
#include <thread>

#include <pqxx/connection>

namespace exchange::database {
    class Transaction;

    class WriterLease {
        private:
            app::DatabaseConfig _config;
            int _pid{};
            std::string _backendStart;
            std::atomic<bool> _active{false};
            std::jthread _monitor;

            void monitor(pqxx::connection& connection, std::stop_token stop);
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
