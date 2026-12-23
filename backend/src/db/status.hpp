#pragma once

#include <functional>

namespace exchange::database {
    enum class Status {
        OK,
        Overloaded,
        Timeout,
        Conflict,
        Constraint,
        Retryable,
        Unavailable,
        CommitUnknown,
        Internal
    };

    using Completion = std::function<void(Status)>;
}
