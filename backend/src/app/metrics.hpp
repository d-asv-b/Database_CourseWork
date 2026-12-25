#pragma once

#include "db/status.hpp"

#include <chrono>
#include <cstddef>
#include <string>
#include <string_view>

#include <json/value.h>

namespace exchange::metrics {
    using Clock = std::chrono::steady_clock;
    enum class Stage {
        Http,
        DatabaseWait,
        Transaction,
        TransactionCommit,
        WriterFence,
        MarketExecution,
        MarketWait,
        Matching,
        Settlement,
        Placement,
        Cancellation,
        Recovery,
        Count
    };
    enum class Outcome {
        Success,
        Rejected,
        Error
    };

    const std::string& correlationId();

    // Восстанавливаем предыдущий контекст даже при синхронном вложенном callback.
    class Trace {
        public:
            explicit Trace(std::string id);
            ~Trace();
            Trace(const Trace&) = delete;
            Trace& operator=(const Trace&) = delete;

        private:
            std::string _previous;
    };

    Outcome outcome(database::Status status);
    std::string_view statusName(database::Status status);
    void observe(Stage stage, Clock::duration duration, Outcome outcome = Outcome::Success);
    void poolCapacity(std::size_t size, bool connected);
    void workerBusy(bool busy);
    Json::Value snapshot();
}
