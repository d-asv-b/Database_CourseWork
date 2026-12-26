import { describe, expect, it } from 'vitest'
import { ApiError } from '@/shared/api/error'
import { marketErrorMessage } from './errors'

const serverMessage = 'raw backend message that must never leak'

describe('marketErrorMessage', () => {
    it.each([
        ['INVALID_PAIR', 'должны различаться'],
        ['INVALID_MARKET_PARAMETERS', 'Некорректные параметры торгов'],
        ['INVALID_MARKET_STATUS', 'Некорректный статус рынка'],
        ['ASSET_NOT_FOUND', 'Один из активов не найден'],
        ['MARKET_NOT_FOUND', 'Рынок не найден'],
        ['MARKET_ACTIVE', 'только у неактивного рынка'],
        ['MARKET_HAS_OPEN_ORDERS', 'открытые заявки'],
        ['CONFLICT', 'уже существует или данные устарели'],
        ['CONSTRAINT_VIOLATION', 'Рынок с такими данными уже существует'],
        ['FORBIDDEN', 'Недостаточно прав для управления рынками'],
        ['INVALID_ID', 'Некорректный идентификатор рынка'],
        ['INVALID_JSON', 'Некорректный запрос'],
        ['BAD_REQUEST', 'Некорректный запрос'],
        ['UNSUPPORTED_MEDIA_TYPE', 'Некорректный запрос'],
        ['INVALID_TOKEN', 'Сессия истекла'],
        ['SESSION_CLOSED', 'Сессия истекла'],
        ['SESSION_CHANGED', 'Сессия истекла'],
        ['COMMIT_UNKNOWN', 'Результат изменения неизвестен'],
        ['INTERNAL_ERROR', 'Результат изменения неизвестен'],
        ['DB_TIMEOUT', 'Результат изменения неизвестен'],
        ['DB_UNAVAILABLE', 'Результат изменения неизвестен'],
        ['DB_OVERLOADED', 'Результат изменения неизвестен'],
        ['DB_RETRYABLE', 'Результат изменения неизвестен'],
        ['INVALID_RESPONSE', 'Результат изменения неизвестен'],
        ['NETWORK_ERROR', 'Нет связи с сервером'],
        ['TIMEOUT', 'Нет связи с сервером'],
    ])('maps %s by backend code without exposing server text', (code, expected) => {
        const message = marketErrorMessage(new ApiError(422, code, serverMessage))

        expect(message).toContain(expected)
        expect(message).not.toContain(serverMessage)
    })

    it('maps status fallbacks when the code is generic', () => {
        expect(marketErrorMessage(new ApiError(401, 'HTTP_401', serverMessage))).toContain(
            'Сессия истекла',
        )
        expect(marketErrorMessage(new ApiError(403, 'HTTP_403', serverMessage))).toContain(
            'Недостаточно прав',
        )
        expect(marketErrorMessage(new ApiError(404, 'HTTP_404', serverMessage))).toContain(
            'Рынок не найден',
        )
        expect(marketErrorMessage(new ApiError(409, 'HTTP_409', serverMessage))).toContain(
            'уже существует',
        )
        expect(marketErrorMessage(new ApiError(422, 'HTTP_422', serverMessage))).toContain(
            'Некорректные параметры торгов',
        )
        expect(marketErrorMessage(new ApiError(400, 'HTTP_400', serverMessage))).toContain(
            'Некорректный запрос',
        )
        expect(marketErrorMessage(new ApiError(415, 'HTTP_415', serverMessage))).toContain(
            'Некорректный запрос',
        )
        expect(marketErrorMessage(new ApiError(500, 'HTTP_500', serverMessage))).toContain(
            'Результат изменения неизвестен',
        )
        expect(marketErrorMessage(new ApiError(503, 'HTTP_503', serverMessage))).toContain(
            'Результат изменения неизвестен',
        )
        expect(marketErrorMessage(new ApiError(0, 'HTTP_0', serverMessage))).toContain(
            'Результат изменения неизвестен',
        )
    })

    it('never exposes raw errors for network failures or unknown exceptions', () => {
        for (const error of [
            new ApiError(0, 'NETWORK_ERROR', serverMessage),
            new ApiError(0, 'TIMEOUT', serverMessage),
            new Error(serverMessage),
            new DOMException(serverMessage, 'AbortError'),
            serverMessage,
            null,
        ]) {
            const message = marketErrorMessage(error)

            expect(message).toContain('Нет связи с сервером')
            expect(message).not.toContain(serverMessage)
        }
    })

    it('returns a generic Russian message for an unexpected status', () => {
        const message = marketErrorMessage(new ApiError(418, 'HTTP_418', serverMessage))

        expect(message).toContain('Не удалось изменить рынок')
        expect(message).not.toContain(serverMessage)
    })
})
