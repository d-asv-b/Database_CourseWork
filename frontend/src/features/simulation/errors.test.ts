import { describe, expect, it } from 'vitest'
import { ApiError } from '@/shared/api/error'
import { isUnknownOutcome, simulationErrorMessage } from './errors'

const serverMessage = 'raw backend message that must never leak'

describe('simulationErrorMessage', () => {
    it.each([
        ['INVALID_SIMULATION_CONFIG', 'Некорректная конфигурация симуляции'],
        ['INVALID_SIMULATION_STATE', 'Команда недоступна в текущем состоянии симуляции'],
        ['SIMULATION_BUSY', 'Очередь команд симуляции заполнена'],
        ['SIMULATION_UNAVAILABLE', 'Симуляция временно недоступна'],
        ['FORBIDDEN', 'Недостаточно прав для управления симуляцией'],
        ['INVALID_TOKEN', 'Сессия истекла'],
        ['SESSION_CLOSED', 'Сессия истекла'],
        ['SESSION_CHANGED', 'Сессия истекла'],
        ['INVALID_DTO', 'Некорректный запрос команды симуляции'],
        ['INVALID_JSON', 'Некорректный запрос команды симуляции'],
        ['BAD_REQUEST', 'Некорректный запрос команды симуляции'],
        ['UNSUPPORTED_MEDIA_TYPE', 'Некорректный запрос команды симуляции'],
        ['NETWORK_ERROR', 'Нет связи с сервером'],
        ['TIMEOUT', 'Нет связи с сервером'],
        ['COMMIT_UNKNOWN', 'Результат команды неизвестен'],
        ['INTERNAL_ERROR', 'Результат команды неизвестен'],
        ['DB_TIMEOUT', 'Результат команды неизвестен'],
        ['DB_UNAVAILABLE', 'Результат команды неизвестен'],
        ['DB_OVERLOADED', 'Результат команды неизвестен'],
        ['DB_RETRYABLE', 'Результат команды неизвестен'],
        ['INVALID_RESPONSE', 'Результат команды неизвестен'],
    ])('maps %s by backend code without exposing server text', (code, expected) => {
        const message = simulationErrorMessage(new ApiError(422, code, serverMessage))

        expect(message).toContain(expected)
        expect(message).not.toContain(serverMessage)
    })

    it('maps status fallbacks when the code is generic', () => {
        expect(simulationErrorMessage(new ApiError(401, 'HTTP_401', serverMessage))).toContain(
            'Сессия истекла',
        )
        expect(simulationErrorMessage(new ApiError(403, 'HTTP_403', serverMessage))).toContain(
            'Недостаточно прав для управления симуляцией',
        )
        expect(simulationErrorMessage(new ApiError(409, 'HTTP_409', serverMessage))).toContain(
            'Команда недоступна в текущем состоянии симуляции',
        )
        expect(simulationErrorMessage(new ApiError(422, 'HTTP_422', serverMessage))).toContain(
            'Некорректная конфигурация симуляции',
        )
        expect(simulationErrorMessage(new ApiError(400, 'HTTP_400', serverMessage))).toContain(
            'Некорректный запрос команды симуляции',
        )
        expect(simulationErrorMessage(new ApiError(415, 'HTTP_415', serverMessage))).toContain(
            'Некорректный запрос команды симуляции',
        )
        expect(simulationErrorMessage(new ApiError(0, 'HTTP_0', serverMessage))).toContain(
            'Нет связи с сервером',
        )
        expect(simulationErrorMessage(new ApiError(408, 'HTTP_408', serverMessage))).toContain(
            'Результат команды неизвестен',
        )
        expect(simulationErrorMessage(new ApiError(500, 'HTTP_500', serverMessage))).toContain(
            'Результат команды неизвестен',
        )
        expect(simulationErrorMessage(new ApiError(503, 'HTTP_503', serverMessage))).toContain(
            'Результат команды неизвестен',
        )
        expect(simulationErrorMessage(new ApiError(504, 'HTTP_504', serverMessage))).toContain(
            'Результат команды неизвестен',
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
            const message = simulationErrorMessage(error)

            expect(message).toContain('Нет связи с сервером')
            expect(message).not.toContain(serverMessage)
        }
    })

    it('returns a generic Russian message for an unexpected status', () => {
        const message = simulationErrorMessage(new ApiError(418, 'HTTP_418', serverMessage))

        expect(message).toContain('Не удалось выполнить команду симуляции')
        expect(message).not.toContain(serverMessage)
    })
})

describe('isUnknownOutcome', () => {
    it.each([
        'INVALID_SIMULATION_CONFIG',
        'INVALID_SIMULATION_STATE',
        'SIMULATION_BUSY',
        'FORBIDDEN',
        'INVALID_TOKEN',
        'SESSION_CLOSED',
        'SESSION_CHANGED',
        'INVALID_DTO',
        'INVALID_JSON',
        'BAD_REQUEST',
        'UNSUPPORTED_MEDIA_TYPE',
    ])('treats %s as a definite rejection', (code) => {
        expect(isUnknownOutcome(new ApiError(409, code, serverMessage))).toBe(false)
    })

    it('treats 4xx responses except timeout as definite rejections', () => {
        expect(isUnknownOutcome(new ApiError(400, 'HTTP_400', serverMessage))).toBe(false)
        expect(isUnknownOutcome(new ApiError(401, 'HTTP_401', serverMessage))).toBe(false)
        expect(isUnknownOutcome(new ApiError(403, 'FORBIDDEN', serverMessage))).toBe(false)
        expect(isUnknownOutcome(new ApiError(409, 'CONFLICT', serverMessage))).toBe(false)
        expect(isUnknownOutcome(new ApiError(422, 'CONSTRAINT_VIOLATION', serverMessage))).toBe(
            false,
        )
        expect(isUnknownOutcome(new ApiError(429, 'RATE_LIMITED', serverMessage))).toBe(false)
        expect(isUnknownOutcome(new ApiError(408, 'HTTP_408', serverMessage))).toBe(true)
    })

    it.each([
        new ApiError(0, 'NETWORK_ERROR', serverMessage),
        new ApiError(0, 'TIMEOUT', serverMessage),
        new ApiError(200, 'INVALID_RESPONSE', serverMessage),
        new ApiError(500, 'COMMIT_UNKNOWN', serverMessage),
        new ApiError(500, 'INTERNAL_ERROR', serverMessage),
        new ApiError(503, 'SIMULATION_UNAVAILABLE', serverMessage),
        new ApiError(503, 'DB_OVERLOADED', serverMessage),
        new ApiError(504, 'DB_TIMEOUT', serverMessage),
        new ApiError(503, 'HTTP_503', serverMessage),
        new ApiError(0, 'HTTP_0', serverMessage),
        new Error(serverMessage),
        new DOMException(serverMessage, 'AbortError'),
        serverMessage,
        null,
    ])('treats transport and server failures as an unknown outcome: %s', (error) => {
        expect(isUnknownOutcome(error)).toBe(true)
    })
})
