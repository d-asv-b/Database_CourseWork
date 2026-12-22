#include "domain_text.hpp"

#include <charconv>
#include <chrono>
#include <format>
#include <stdexcept>

namespace exchange::conversion {
    #pragma region BIGINT
    std::string Text<std::int64_t>::format(std::int64_t value) {
        return std::to_string(value);
    }

    std::int64_t Text<std::int64_t>::parse(std::string_view text) {
        if (text.empty()) {
            throw std::invalid_argument("Expected a BIGINT string");
        }

        std::int64_t value{};
        const auto end = text.data() + text.size();
        const auto [ptr, error] = std::from_chars(text.data(), end, value);
        if (error != std::errc{} || ptr != end) {
            throw std::invalid_argument("Invalid BIGINT or value outside its range");
        }
        return value;
    }
    #pragma endregion BIGINT

    #pragma region Timestamp
    namespace {
        using namespace std::chrono;

        enum class TimestampFormat {
            Rfc3339,
            PostgreSQL
        };

        unsigned digits(std::string_view text) {
            unsigned value{};
            const auto end = text.data() + text.size();
            const auto [ptr, error] = std::from_chars(text.data(), end, value);
            if (error != std::errc{} || ptr != end) {
                throw std::invalid_argument("Invalid timestamp digits");
            }
            return value;
        }

        seconds parseOffset(std::string_view zone, TimestampFormat format) {
            if (zone == "Z") {
                return seconds{0};
            }

            // PostgreSQL может опустить минуты или добавить секунды смещения.
            const bool postgresOffset = format == TimestampFormat::PostgreSQL &&
                                        (zone.size() == 3 || zone.size() == 9);
            if (zone.size() != 6 && !postgresOffset) {
                throw std::invalid_argument("Expected a timestamp with a UTC offset");
            }
            if ((zone.front() != '+' && zone.front() != '-') ||
                (zone.size() >= 6 && zone[3] != ':') || (zone.size() == 9 && zone[6] != ':')) {
                throw std::invalid_argument("Invalid UTC offset");
            }

            const auto h = digits(zone.substr(1, 2));
            const auto m = zone.size() >= 6 ? digits(zone.substr(4, 2)) : 0;
            const auto s = zone.size() == 9 ? digits(zone.substr(7, 2)) : 0;
            if (h > 23 || m > 59 || s > 59) {
                throw std::invalid_argument("UTC offset out of range");
            }

            const auto offset = hours{h} + minutes{m} + seconds{s};
            return zone.front() == '-' ? -offset : offset;
        }

        void checkRange(types::Timestamp value) {
            if (value < sys_days{year{1}/January/1} || value >= sys_days{year{10000}/January/1}) {
                throw std::invalid_argument("Timestamp requires a UTC year between 0001 and 9999");
            }
        }

        microseconds readFraction(std::string_view& text) {
            if (!text.starts_with('.')) {
                return microseconds{0};
            }

            text.remove_prefix(1);
            const auto count = text.find_first_not_of("0123456789");
            if (count == 0 || count > 6) {
                throw std::invalid_argument("Expected 1 to 6 fractional second digits");
            }

            microseconds fraction{digits(text.substr(0, count))};
            for (auto i = count; i < 6; ++i) {
                fraction *= 10;
            }
            text.remove_prefix(count);
            return fraction;
        }

        types::Timestamp parseTimestamp(std::string_view text, TimestampFormat format) {
            if (text.size() < 20 || text[4] != '-' || text[7] != '-' || text[13] != ':' || text[16] != ':') {
                throw std::invalid_argument("Invalid timestamp format");
            }

            if (text[10] != 'T' && !(format == TimestampFormat::PostgreSQL && text[10] == ' ')) {
                throw std::invalid_argument("Invalid timestamp separator");
            }

            const year_month_day date{
                year{static_cast<int>(digits(text.substr(0, 4)))},
                month{digits(text.substr(5, 2))},
                day{digits(text.substr(8, 2))}
            };
            const auto h = digits(text.substr(11, 2));
            const auto m = digits(text.substr(14, 2));
            const auto s = digits(text.substr(17, 2));
            if (!date.ok() || date.year() == year{0} || h > 23 || m > 59 || s > 59) {
                throw std::invalid_argument("Invalid date or time");
            }

            text.remove_prefix(19);
            const auto fraction = readFraction(text);
            const auto offset = parseOffset(text, format);
            const auto utc = sys_days{date} + hours{h} + minutes{m} + seconds{s} + fraction - offset;
            checkRange(utc);
            return utc;
        }
    }

    std::string Text<types::Timestamp>::format(types::Timestamp value) {
        checkRange(value);
        return std::format("{:%FT%T}Z", value);
    }

    types::Timestamp Text<types::Timestamp>::parse(std::string_view text) {
        return parseTimestamp(text, TimestampFormat::Rfc3339);
    }

    types::Timestamp Text<types::Timestamp>::parseSql(std::string_view text) {
        return parseTimestamp(text, TimestampFormat::PostgreSQL);
    }
    #pragma endregion Timestamp
}
