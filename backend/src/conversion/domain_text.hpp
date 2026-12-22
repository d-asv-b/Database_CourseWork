#pragma once

#include "domain/enums.hpp"
#include "domain/id.hpp"
#include "domain/value.hpp"

#include <cstddef>
#include <cstdint>
#include <string>
#include <string_view>

namespace exchange::conversion {
    // Для каждого типа задаём формат записи, правила разбора и размер буфера libpqxx в байтах.
    template<typename T>
    struct Text;

    #pragma region BIGINT and identifiers
    template<>
    struct Text<std::int64_t> {
        static constexpr std::size_t maxSize = 20;

        static std::string format(std::int64_t value);
        static std::int64_t parse(std::string_view text);
    };

    template<typename Tag>
    struct Text<types::Id<Tag>> {
        static constexpr std::size_t maxSize = Text<std::int64_t>::maxSize;

        static std::string format(types::Id<Tag> id) {
            return Text<std::int64_t>::format(id.value());
        }

        static types::Id<Tag> parse(std::string_view text) {
            return types::Id<Tag>{Text<std::int64_t>::parse(text)};
        }
    };
    #pragma endregion BIGINT and identifiers

    #pragma region Decimal and financial values
    template<>
    struct Text<types::Decimal> {
        // 40 цифр, знак и десятичная точка.
        static constexpr std::size_t maxSize = 42;

        static std::string format(const types::Decimal& value) {
            return value.toString();
        }

        static types::Decimal parse(std::string_view text) {
            return types::Decimal::fromString(text);
        }
    };

    template<typename Tag>
    struct Text<types::Value<Tag>> {
        static constexpr std::size_t maxSize = Text<types::Decimal>::maxSize;

        static std::string format(const types::Value<Tag>& value) {
            return Text<types::Decimal>::format(value.value());
        }

        static types::Value<Tag> parse(std::string_view text) {
            return types::Value<Tag>{Text<types::Decimal>::parse(text)};
        }
    };
    #pragma endregion Decimal and financial values

    #pragma region Domain enums
    template<typename Enum, Enum (*Parser)(std::string_view)>
    struct EnumText {
        static constexpr std::size_t maxSize = 32;

        static std::string_view format(Enum value) {
            return types::toString(value);
        }

        static Enum parse(std::string_view text) {
            return Parser(text);
        }
    };

    template<>
    struct Text<types::UserStatus> : EnumText<types::UserStatus, types::parseUserStatus> {};

    template<>
    struct Text<types::MarketStatus> : EnumText<types::MarketStatus, types::parseMarketStatus> {};

    template<>
    struct Text<types::OrderSide> : EnumText<types::OrderSide, types::parseOrderSide> {};

    template<>
    struct Text<types::OrderType> : EnumText<types::OrderType, types::parseOrderType> {};

    template<>
    struct Text<types::OrderStatus> : EnumText<types::OrderStatus, types::parseOrderStatus> {};

    template<>
    struct Text<types::AccountType> : EnumText<types::AccountType, types::parseAccountType> {};

    template<>
    struct Text<types::ReservationStatus> : EnumText<types::ReservationStatus, types::parseReservationStatus> {};

    template<>
    struct Text<types::TransferDirection> : EnumText<types::TransferDirection, types::parseTransferDirection> {};

    template<>
    struct Text<types::TransferStatus> : EnumText<types::TransferStatus, types::parseTransferStatus> {};

    template<>
    struct Text<types::LedgerTransactionType>
        : EnumText<types::LedgerTransactionType, types::parseLedgerTransactionType> {};
    #pragma endregion Domain enums

    template<>
    struct Text<types::Timestamp> {
        static constexpr std::size_t maxSize = 27;

        // Запись всегда в UTC с шестью знаками после точки.
        static std::string format(types::Timestamp value);
        static types::Timestamp parse(std::string_view text);

        // PostgreSQL в режиме ISO разделяет дату и время пробелом и допускает смещение вида +03.
        static types::Timestamp parseSql(std::string_view text);
    };
}
