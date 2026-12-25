import { describe, expect, it } from 'vitest'
import { ApiError } from '@/shared/api/error'
import { cancelOrderError, isDefiniteRejection, orderError } from './errors'

const unknownResult = 'Результат неизвестен. Проверьте список ордеров'

describe('order errors', () => {
    it.each([
        ['INSUFFICIENT_FUNDS', 'Недостаточно доступных средств'],
        ['INVALID_ORDER', 'Заявка не соответствует правилам рынка'],
        ['INVALID_ORDER_STATE', 'Заявка уже исполнена или отменена'],
        ['MARKET_NOT_FOUND', 'Торговая пара недоступна'],
        ['ORDER_REQUEST_CONFLICT', 'Ключ заявки уже использован для другой операции'],
    ])('maps %s strictly by code', (code, message) => {
        expect(orderError(new ApiError(422, code, 'server message'))).toBe(message)
        expect(orderError(new ApiError(409, code, 'server message'))).toBe(message)
    })

    it.each([
        new ApiError(0, 'TIMEOUT', 'timeout'),
        new ApiError(0, 'NETWORK_ERROR', 'offline'),
        new ApiError(401, 'SESSION_CLOSED', 'session closed'),
        new ApiError(500, 'COMMIT_UNKNOWN', 'commit unknown'),
        new ApiError(200, 'INVALID_RESPONSE', 'unreadable success'),
        new ApiError(201, 'INVALID_RESPONSE', 'invalid success'),
        new ApiError(500, 'INTERNAL_ERROR', 'internal'),
        new ApiError(503, 'DB_UNAVAILABLE', 'unavailable'),
        new ApiError(504, 'DB_TIMEOUT', 'timeout'),
        new ApiError(408, 'REQUEST_TIMEOUT', 'timeout'),
        new Error('unknown'),
        new DOMException('aborted', 'AbortError'),
    ])('treats an undefined placement outcome as unknown: %#', (error) => {
        expect(orderError(error)).toBe(unknownResult)
    })

    it('keeps the definite rejection contract and generic rejection message', () => {
        const definite = new ApiError(400, 'BAD_REQUEST', 'bad request')
        expect(isDefiniteRejection(definite)).toBe(true)
        expect(orderError(definite)).toBe('Сервер отклонил заявку')
        expect(isDefiniteRejection(new ApiError(408, 'TIMEOUT', 'timeout'))).toBe(false)
        expect(isDefiniteRejection(new ApiError(500, 'COMMIT_UNKNOWN', 'unknown'))).toBe(false)
        expect(isDefiniteRejection(new ApiError(401, 'SESSION_CLOSED', 'closed'))).toBe(false)
        expect(isDefiniteRejection(new Error('network'))).toBe(false)
    })

    it('reports an explicit HTTP 401 as an authorization failure, not an unknown outcome', () => {
        const unauthorized = new ApiError(401, 'INVALID_TOKEN', 'expired')
        expect(isDefiniteRejection(unauthorized)).toBe(true)
        expect(orderError(unauthorized)).toBe('Сессия истекла. Обновите страницу.')
    })
})

describe('cancel errors', () => {
    it('maps cancellation failures by code without inventing a cause for generic 409', () => {
        const state = cancelOrderError(new ApiError(409, 'INVALID_ORDER_STATE', 'state'))
        expect(state).toContain('обрабатывается')
        expect(state).toContain('исполнена или отменена')

        const conflict = cancelOrderError(new ApiError(409, 'CONFLICT', 'database conflict'))
        expect(conflict).toBe('Не удалось отменить ордер. Попробуйте ещё раз.')
        expect(conflict).not.toContain('исполнен')
        expect(cancelOrderError(new ApiError(404, 'ORDER_NOT_FOUND', 'missing'))).toBe(
            'Ордер не найден',
        )
        expect(cancelOrderError(new ApiError(403, 'NOT_OWNER', 'forbidden'))).toBe(
            'Нет доступа к ордеру',
        )
        expect(cancelOrderError(new ApiError(401, 'INVALID_TOKEN', 'expired'))).toBe(
            'Сессия истекла. Обновите страницу.',
        )
        expect(cancelOrderError(new ApiError(503, 'DB_UNAVAILABLE', 'unavailable'))).toContain(
            'Не удалось отменить ордер',
        )
        expect(cancelOrderError(new Error('offline'))).toBe(
            'Не удалось отменить ордер. Проверьте соединение.',
        )
    })
})
