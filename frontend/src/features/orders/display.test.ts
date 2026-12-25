import { describe, expect, it } from 'vitest'
import { ApiError } from '@/shared/api/error'
import { cancelOrderError } from './errors'
import {
    formatOrderAmount,
    formatOrderTime,
    orderQuantities,
    sideLabel,
    typeLabel,
} from './display'
import { canCancelOrder, orderStatusLabel } from './statuses'
import type { Order } from './types'

const order: Order = {
    id: '1',
    market_id: '10',
    side: 'BUY',
    order_type: 'LIMIT',
    status: 'OPEN',
    quantity: '0.12345678901234567891',
    filled_quantity: '0.00000000000000000001',
    remaining_quantity: '0.12345678901234567890',
    price: '101.250000000000000001',
    created_at: '2026-01-02T03:04:05Z',
    updated_at: null,
    matching_pending: false,
}

describe('order display', () => {
    it('formats all order amounts with decimal.js without number rounding', () => {
        expect(
            orderQuantities({
                quantity: '10000000000000000000',
                filled_quantity: '0.00000000000000000001',
            }).remaining,
        ).toBe('9999999999999999999.99999999999999999999')
        expect(orderQuantities(order)).toEqual({
            quantity: '0.12345678901234567891',
            filled: '0.00000000000000000001',
            remaining: '0.1234567890123456789',
        })
        expect(formatOrderAmount(order.price)).toBe('101.250000000000000001')
        expect(formatOrderAmount(null)).toBe('—')
        expect(formatOrderAmount('not-a-number')).toBe('—')
    })

    it('maps all five statuses and matching_pending', () => {
        const statuses = {
            OPEN: 'Открыт',
            PARTIALLY_FILLED: 'Частично исполнен',
            FILLED: 'Исполнен',
            CANCELED: 'Отменён',
            REJECTED: 'Отклонён',
        }
        for (const [status, label] of Object.entries(statuses)) {
            expect(
                orderStatusLabel({ status: status as Order['status'], matching_pending: false }),
            ).toBe(label)
        }
        expect(orderStatusLabel({ status: 'OPEN', matching_pending: true })).toBe('Обрабатывается')
    })

    it('allows cancel only for open or partially filled orders without matching pending', () => {
        expect(canCancelOrder({ status: 'OPEN', matching_pending: false })).toBe(true)
        expect(canCancelOrder({ status: 'PARTIALLY_FILLED', matching_pending: false })).toBe(true)
        expect(canCancelOrder({ status: 'FILLED', matching_pending: false })).toBe(false)
        expect(canCancelOrder({ status: 'CANCELED', matching_pending: false })).toBe(false)
        expect(canCancelOrder({ status: 'REJECTED', matching_pending: false })).toBe(false)
        expect(canCancelOrder({ status: 'OPEN', matching_pending: true })).toBe(false)
        expect(canCancelOrder({ status: 'PARTIALLY_FILLED', matching_pending: true })).toBe(false)
    })

    it('formats creation time defensively', () => {
        expect(formatOrderTime(order.created_at)).toMatch(/02\.01\.2026/)
        expect(formatOrderTime('invalid')).toBe('—')
        expect(formatOrderTime(null)).toBe('—')
    })

    it('localizes side and type', () => {
        expect(sideLabel('BUY')).toBe('Покупка')
        expect(sideLabel('SELL')).toBe('Продажа')
        expect(typeLabel('LIMIT')).toBe('Лимитная')
        expect(typeLabel('MARKET')).toBe('Рыночная')
    })

    it('explains cancellation races and errors', () => {
        expect(cancelOrderError(new ApiError(409, 'INVALID_ORDER_STATE', 'state'))).toBe(
            'Ордер нельзя отменить: заявка уже исполнена или отменена либо обрабатывается на рынке',
        )
        expect(cancelOrderError(new ApiError(409, 'CONFLICT', 'conflict'))).toBe(
            'Не удалось отменить ордер. Попробуйте ещё раз.',
        )
        expect(cancelOrderError(new ApiError(404, 'ORDER_NOT_FOUND', 'missing'))).toBe(
            'Ордер не найден',
        )
        expect(cancelOrderError(new ApiError(403, 'NOT_OWNER', 'forbidden'))).toBe(
            'Нет доступа к ордеру',
        )
        expect(cancelOrderError(new ApiError(503, 'DB_UNAVAILABLE', 'unavailable'))).toContain(
            'Не удалось отменить ордер',
        )
    })
})
