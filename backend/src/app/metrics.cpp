#include "metrics.hpp"

#include <algorithm>
#include <array>
#include <cstdint>
#include <mutex>
#include <utility>

#include <spdlog/spdlog.h>

namespace exchange::metrics {
    namespace {
        thread_local std::string currentId = "-";
        constexpr std::array names{
            "http",
            "db_queue",
            "transaction",
            "transaction_commit",
            "writer_fence",
            "market_execution",
            "market_queue",
            "matching",
            "settlement",
            "placement",
            "cancellation",
            "recovery"
        };
        static_assert(names.size() == static_cast<std::size_t>(Stage::Count));
        constexpr std::array outcomes{"success", "rejected", "error"};
        constexpr std::size_t window = 60;
        struct Bucket {
                std::int64_t second = -1;
                std::array<std::uint64_t, 3> counts{};
        };
        struct Series {
                std::array<double, 1024> samples{};
                std::uint64_t total{};
                std::array<std::uint64_t, 3> counts{};
                std::array<Bucket, window> buckets{};
        };
        struct Registry {
                std::array<Series, names.size()> series{};
                std::size_t active{};
                std::size_t capacity{};
                std::uint64_t saturated{};
        };
        std::mutex mutex;
        Registry registry;

        auto secondsNow() {
            return std::chrono::duration_cast<std::chrono::seconds>(Clock::now().time_since_epoch())
                .count();
        }

        Json::Value summarize(Series& series, std::int64_t now) {
            Json::Value result;
            const auto size = std::min<std::uint64_t>(series.total, series.samples.size());
            std::sort(series.samples.begin(), series.samples.begin() + size);
            // Ближайший ранг, без интерполяции между наблюдениями.
            for (const auto percentile : {50, 95, 99}) {
                const auto key = "p" + std::to_string(percentile) + "_ms";
                if (size) {
                    result[key] = series.samples[(size * percentile + 99) / 100 - 1];
                }
                else {
                    result[key] = Json::nullValue;
                }
            }
            std::uint64_t recent{};
            std::uint64_t errors{};
            for (std::size_t i = 0; i < outcomes.size(); ++i) {
                std::uint64_t count{};
                for (const auto& bucket : series.buckets) {
                    if (bucket.second > now - static_cast<std::int64_t>(window)) {
                        count += bucket.counts[i];
                    }
                }
                result["total"][outcomes[i]] = Json::UInt64(series.counts[i]);
                result["per_second"][outcomes[i]] = static_cast<double>(count) / window;
                recent += count;
                if (i == static_cast<std::size_t>(Outcome::Error)) {
                    errors = count;
                }
            }
            result["error_rate"] = recent ? static_cast<double>(errors) / recent : 0.0;
            return result;
        }
    }

    const std::string& correlationId() {
        return currentId;
    }
    Trace::Trace(std::string id) : _previous(std::exchange(currentId, std::move(id))) {}
    Trace::~Trace() {
        currentId = std::move(_previous);
    }

    Outcome outcome(database::Status status) {
        using database::Status;
        if (status == Status::OK) {
            return Outcome::Success;
        }
        const bool rejected = status == Status::Overloaded || status == Status::Conflict ||
                              status == Status::Constraint;
        return rejected ? Outcome::Rejected : Outcome::Error;
    }

    std::string_view statusName(database::Status status) {
        using database::Status;
        switch (status) {
            case Status::OK:
                return "ok";
            case Status::Overloaded:
                return "overloaded";
            case Status::Timeout:
                return "timeout";
            case Status::Conflict:
                return "conflict";
            case Status::Constraint:
                return "constraint";
            case Status::Retryable:
                return "retryable";
            case Status::Unavailable:
                return "unavailable";
            case Status::CommitUnknown:
                return "commit_unknown";
            case Status::Internal:
                return "internal";
        }
        return "unknown";
    }

    void observe(Stage stage, Clock::duration duration, Outcome result) {
        const auto index = static_cast<std::size_t>(stage);
        const auto kind = static_cast<std::size_t>(result);
        const auto ms = std::chrono::duration<double, std::milli>(duration).count();
        {
            std::lock_guard lock(mutex);
            const auto now = secondsNow();
            auto& data = registry.series[index];
            data.samples[data.total % data.samples.size()] = ms;
            ++data.total;
            ++data.counts[kind];
            auto& bucket = data.buckets[now % window];
            if (bucket.second != now) {
                bucket = Bucket{now};
            }
            ++bucket.counts[kind];
        }
        if (stage != Stage::Http) {
            spdlog::debug(
                "stage={} outcome={} duration_ms={:.3f} correlation_id={}",
                names[index],
                outcomes[kind],
                ms,
                currentId
            );
        }
    }

    void poolCapacity(std::size_t size, bool connected) {
        std::lock_guard lock(mutex);
        if (connected) {
            registry.capacity += size;
        }
        else {
            registry.capacity -= size;
        }
    }

    void workerBusy(bool busy) {
        std::lock_guard lock(mutex);
        if (busy) {
            ++registry.active;
            if (registry.active == registry.capacity) {
                ++registry.saturated;
            }
        }
        else {
            --registry.active;
        }
    }

    Json::Value snapshot() {
        Registry copy;
        std::int64_t now;
        {
            std::lock_guard lock(mutex);
            copy = registry;
            now = secondsNow();
        }
        Json::Value result;
        for (std::size_t i = 0; i < names.size(); ++i) {
            result[names[i]] = summarize(copy.series[i], now);
        }
        auto& pool = result["db_pool"];
        pool["capacity"] = Json::UInt64(copy.capacity);
        pool["busy"] = Json::UInt64(copy.active);
        pool["saturation"] = copy.capacity ? static_cast<double>(copy.active) / copy.capacity : 0.0;
        pool["saturated_total"] = Json::UInt64(copy.saturated);
        return result;
    }
}
