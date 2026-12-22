#pragma once

#include "conversion/domain_text.hpp"

#include <pqxx/strconv>

#include <concepts>
#include <span>
#include <stdexcept>
#include <type_traits>

namespace exchange::database {
    // Обычный BIGINT обрабатывает сама libpqxx.
    template<typename T>
    concept DomainType = !std::same_as<T, std::int64_t> && requires {
        conversion::Text<T>::maxSize;
    };
}

namespace pqxx {
    // Для перечислений и std::optional библиотека уже определяет nullness.
    template<exchange::database::DomainType T>
        requires (!std::is_enum_v<T>)
    struct nullness<T> final : no_null<T> {};

    template<exchange::database::DomainType T>
    struct string_traits<T> final {
        using Text = exchange::conversion::Text<T>;

        static constexpr std::size_t size_buffer(const T&) noexcept {
            return Text::maxSize;
        }

        static std::string_view to_buf(std::span<char> buffer, const T& value, ctx context = {}) {
            try {
                // Возвращаем string_view на буфер libpqxx, поскольку локальная строка будет уничтожена.
                const auto text = Text::format(value);
                const auto size = pqxx::into_buf(buffer, std::string_view{text}, context);

                return {buffer.data(), size};
            }
            catch (const std::invalid_argument& error) {
                throw conversion_error{error.what(), context.loc};
            }
        }

        static T from_string(std::string_view text, ctx context = {}) {
            try {
                if constexpr (std::same_as<T, exchange::types::Timestamp>) {
                    return Text::parseSql(text);
                }
                else {
                    return Text::parse(text);
                }
            }
            catch (const std::invalid_argument& error) {
                throw conversion_error{error.what(), context.loc};
            }
            catch (const std::overflow_error& error) {
                throw conversion_error{error.what(), context.loc};
            }
        }
    };
}
