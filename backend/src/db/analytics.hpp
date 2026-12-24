#pragma once

#include "db/market_data_repository.hpp"

#include <cstdint>
#include <optional>

#include <pqxx/pqxx>

namespace exchange::database {
    enum class Report {
        Trades,
        Orders,
        Transfers,
        Book
    };

    struct ReportFilter {
            Report report;
            std::optional<CandleRange> range{};
            std::optional<std::int64_t> market{};
            int limit = 50;
            int offset = 0;
    };

    pqxx::result readReport(Transaction& tx, const ReportFilter& filter);
}
