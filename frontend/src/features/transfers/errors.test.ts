import { describe, expect, it } from 'vitest'
import { ApiError } from '@/shared/api/error'
import { isConfirmedRetryRejection, isDefiniteRejection, transferError } from './errors'

const unknownResult = 'Результат перевода неизвестен. Повторите операцию с тем же ключом.'

describe('transfer errors', () => {
    it.each([
        ['INVALID_TRANSFER', 'Сумма должна быть положительной и соответствовать точности актива'],
        ['ASSET_NOT_FOUND', 'Актив не найден'],
        ['IDEMPOTENCY_CONFLICT', 'Ключ операции уже использован для другого перевода'],
        ['TRANSFER_REJECTED', 'Сервер отклонил перевод'],
        ['INVALID_IDEMPOTENCY_KEY', 'Некорректный ключ операции'],
        ['INVALID_JSON', 'Некорректный запрос на перевод'],
        ['BAD_REQUEST', 'Некорректный запрос на перевод'],
        ['UNSUPPORTED_MEDIA_TYPE', 'Некорректный формат запроса'],
    ])('maps %s strictly by code', (code, message) => {
        expect(transferError(new ApiError(422, code, 'server message'))).toBe(message)
        expect(transferError(new ApiError(400, code, 'server message'))).toBe(message)
    })

    it('does not assume insufficient funds for a generic TRANSFER_REJECTED', () => {
        const message = transferError(new ApiError(422, 'TRANSFER_REJECTED', 'rejected'))
        expect(message.toLowerCase()).not.toContain('недостаточно')
        expect(message.toLowerCase()).not.toContain('средств')
    })

    it.each([
        new ApiError(0, 'TIMEOUT', 'timeout'),
        new ApiError(0, 'NETWORK_ERROR', 'offline'),
        new ApiError(401, 'SESSION_CLOSED', 'session closed'),
        new ApiError(500, 'COMMIT_UNKNOWN', 'commit unknown'),
        new ApiError(201, 'INVALID_RESPONSE', 'unreadable success'),
        new ApiError(500, 'INTERNAL_ERROR', 'internal'),
        new ApiError(503, 'DB_UNAVAILABLE', 'unavailable'),
        new ApiError(503, 'DB_OVERLOADED', 'overloaded'),
        new ApiError(504, 'DB_TIMEOUT', 'timeout'),
        new ApiError(408, 'REQUEST_TIMEOUT', 'timeout'),
        new Error('unknown'),
        new DOMException('aborted', 'AbortError'),
    ])('treats an undefined transfer outcome as unknown: %#', (error) => {
        expect(transferError(error)).toBe(unknownResult)
    })

    it('keeps the definite rejection contract and generic rejection message', () => {
        const definite = new ApiError(400, 'UNKNOWN_CLIENT_ERROR', 'bad request')
        expect(isDefiniteRejection(definite)).toBe(true)
        expect(transferError(definite)).toBe('Сервер отклонил перевод')
        expect(isDefiniteRejection(new ApiError(409, 'CONFLICT', 'conflict'))).toBe(true)
        expect(isDefiniteRejection(new ApiError(408, 'TIMEOUT', 'timeout'))).toBe(false)
        expect(isDefiniteRejection(new ApiError(500, 'COMMIT_UNKNOWN', 'unknown'))).toBe(false)
        expect(isDefiniteRejection(new ApiError(401, 'SESSION_CLOSED', 'closed'))).toBe(false)
        expect(isDefiniteRejection(new Error('network'))).toBe(false)
    })

    it('reports an explicit HTTP 401 as a definite authorization failure', () => {
        const unauthorized = new ApiError(401, 'INVALID_TOKEN', 'expired')
        expect(isDefiniteRejection(unauthorized)).toBe(true)
        expect(transferError(unauthorized)).toBe('Сессия истекла. Обновите страницу.')
    })

    it('confirms only TRANSFER_REJECTED as the outcome of a retried unknown transfer', () => {
        expect(isConfirmedRetryRejection(new ApiError(422, 'TRANSFER_REJECTED', 'rejected'))).toBe(
            true,
        )
        expect(isConfirmedRetryRejection(new ApiError(401, 'INVALID_TOKEN', 'expired'))).toBe(false)
        expect(isConfirmedRetryRejection(new ApiError(403, 'FORBIDDEN', 'forbidden'))).toBe(false)
        expect(isConfirmedRetryRejection(new ApiError(429, 'RATE_LIMITED', 'slow down'))).toBe(
            false,
        )
        expect(isConfirmedRetryRejection(new ApiError(500, 'COMMIT_UNKNOWN', 'unknown'))).toBe(
            false,
        )
        expect(
            isConfirmedRetryRejection(new ApiError(409, 'IDEMPOTENCY_CONFLICT', 'conflict')),
        ).toBe(false)
        expect(isConfirmedRetryRejection(new ApiError(422, 'INVALID_TRANSFER', 'precision'))).toBe(
            false,
        )
        expect(isConfirmedRetryRejection(new Error('network'))).toBe(false)
    })
})
