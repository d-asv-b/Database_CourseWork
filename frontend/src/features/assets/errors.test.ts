import { describe, expect, it } from 'vitest'
import { ApiError } from '@/shared/api/error'
import { assetErrorMessage } from './errors'

const serverMessage = 'raw backend message that must never leak'

describe('assetErrorMessage', () => {
    it.each([
        ['INVALID_ASSET', 'Некорректные данные актива'],
        ['ASSET_NOT_FOUND', 'Актив не найден'],
        ['ASSET_PRECISION_IN_USE', 'Точность актива нельзя изменить'],
        ['CONFLICT', 'конфликтует с существующими данными'],
        ['CONSTRAINT_VIOLATION', 'Актив с такими данными уже существует'],
        ['FORBIDDEN', 'Недостаточно прав для управления активами'],
        ['INVALID_ID', 'Некорректный идентификатор актива'],
        ['INVALID_JSON', 'Некорректный запрос'],
        ['BAD_REQUEST', 'Некорректный запрос'],
        ['UNSUPPORTED_MEDIA_TYPE', 'Некорректный запрос'],
        ['INVALID_TOKEN', 'Сессия истекла'],
        ['SESSION_CLOSED', 'Сессия истекла'],
        ['SESSION_CHANGED', 'Сессия истекла'],
        ['COMMIT_UNKNOWN', 'Результат сохранения неизвестен'],
        ['INTERNAL_ERROR', 'Результат сохранения неизвестен'],
        ['DB_TIMEOUT', 'Результат сохранения неизвестен'],
        ['DB_UNAVAILABLE', 'Результат сохранения неизвестен'],
        ['DB_OVERLOADED', 'Результат сохранения неизвестен'],
        ['DB_RETRYABLE', 'Результат сохранения неизвестен'],
        ['INVALID_RESPONSE', 'Результат сохранения неизвестен'],
        ['NETWORK_ERROR', 'Нет связи с сервером'],
        ['TIMEOUT', 'Нет связи с сервером'],
    ])('maps %s by backend code without exposing server text', (code, expected) => {
        const message = assetErrorMessage(new ApiError(422, code, serverMessage))

        expect(message).toContain(expected)
        expect(message).not.toContain(serverMessage)
    })

    it('reports a taken symbol for create conflicts without suggesting a retry', () => {
        const createMessage = assetErrorMessage(
            new ApiError(409, 'CONFLICT', serverMessage),
            'create',
        )

        expect(createMessage).toContain('Символ уже занят')
        expect(createMessage).not.toContain('повтор')
        expect(createMessage).not.toContain(serverMessage)

        const editMessage = assetErrorMessage(new ApiError(409, 'CONFLICT', serverMessage), 'edit')

        expect(editMessage).toContain('Обновите список и повторите')
        expect(editMessage).not.toContain('Символ уже занят')

        const createStatusMessage = assetErrorMessage(
            new ApiError(409, 'HTTP_409', serverMessage),
            'create',
        )

        expect(createStatusMessage).toContain('Символ уже занят')
        expect(createStatusMessage).not.toContain('повтор')
    })

    it('maps status fallbacks when the code is generic', () => {
        expect(assetErrorMessage(new ApiError(401, 'HTTP_401', serverMessage))).toContain(
            'Сессия истекла',
        )
        expect(assetErrorMessage(new ApiError(403, 'HTTP_403', serverMessage))).toContain(
            'Недостаточно прав',
        )
        expect(assetErrorMessage(new ApiError(404, 'HTTP_404', serverMessage))).toContain(
            'Актив не найден',
        )
        expect(assetErrorMessage(new ApiError(409, 'HTTP_409', serverMessage))).toContain(
            'конфликтует',
        )
        expect(assetErrorMessage(new ApiError(422, 'HTTP_422', serverMessage))).toContain(
            'Некорректные данные актива',
        )
        expect(assetErrorMessage(new ApiError(400, 'HTTP_400', serverMessage))).toContain(
            'Некорректный запрос',
        )
        expect(assetErrorMessage(new ApiError(500, 'HTTP_500', serverMessage))).toContain(
            'Результат сохранения неизвестен',
        )
        expect(assetErrorMessage(new ApiError(503, 'HTTP_503', serverMessage))).toContain(
            'Результат сохранения неизвестен',
        )
        expect(assetErrorMessage(new ApiError(0, 'HTTP_0', serverMessage))).toContain(
            'Результат сохранения неизвестен',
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
            const message = assetErrorMessage(error)

            expect(message.length).toBeGreaterThan(0)
            expect(message).not.toContain(serverMessage)
        }
    })

    it('returns a safe generic message for unexpected HTTP statuses', () => {
        const message = assetErrorMessage(new ApiError(418, 'TEAPOT', serverMessage))

        expect(message).toBe('Не удалось сохранить актив. Попробуйте ещё раз.')
        expect(message).not.toContain(serverMessage)
    })
})
