#pragma once

#include "conversion/domain_text.hpp"

#include <json/value.h>

#include <concepts>
#include <optional>
#include <stdexcept>
#include <utility>

namespace exchange::server {
    namespace detail {
        template<typename T>
        inline constexpr bool isOptional = false;

        template<typename T>
        inline constexpr bool isOptional<std::optional<T>> = true;

        // BIGINT и Decimal передаём строками, чтобы клиент не потерял точность.
        template<typename T>
        concept JsonInteger = std::same_as<T, std::int16_t> || std::same_as<T, std::int32_t>;

        std::string readString(const Json::Value& value);
        std::int32_t readInteger(const Json::Value& value);
    }

    template<typename T>
    [[nodiscard]] Json::Value toJson(const T& value) {
        if constexpr (detail::isOptional<T>) {
            return value ? toJson(*value) : Json::Value{ Json::nullValue };
        }
        else if constexpr (
            detail::JsonInteger<T> ||
            std::same_as<T, bool>  ||
            std::same_as<T, std::string>
        ) {
            return Json::Value{ value };
        }
        else {
            return Json::Value{ std::string{ conversion::Text<T>::format(value) } };
        }
    }

    // Наличие поля проверяет вызывающий код. Для std::optional явный null означает отсутствие значения.
    template<typename T>
    [[nodiscard]] T fromJson(const Json::Value& value) {
        if constexpr (detail::isOptional<T>) {
            if (value.isNull()) {
                return std::nullopt;
            }

            return fromJson<typename T::value_type>(value);
        }
        else if constexpr (std::same_as<T, bool>) {
            if (!value.isBool()) {
                throw std::invalid_argument("Expected a JSON boolean");
            }

            return value.asBool();
        }
        else if constexpr (detail::JsonInteger<T>) {
            const auto number = detail::readInteger(value);
            if (!std::in_range<T>(number)) {
                throw std::invalid_argument("JSON integer out of range");
            }

            return static_cast<T>(number);
        }
        else if constexpr (std::same_as<T, std::string>) {
            return detail::readString(value);
        }
        else {
            return conversion::Text<T>::parse(detail::readString(value));
        }
    }
}
