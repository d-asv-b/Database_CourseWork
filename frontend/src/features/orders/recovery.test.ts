// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { MarketPair } from '@/features/market/types'
import {
    beginAttempt,
    completeAttempt,
    createAttempt,
    dismissAttempt,
    holdAttempt,
    readAttempt,
    readEntry,
    rejectAttempt,
    releaseEntry,
    saveAttempt,
    subscribeEntry,
} from './recovery'
import type { OrderBody } from './schemas'
import type { Order } from './types'

const firstKey = '00000000-0000-4000-8000-000000000001'
const secondKey = '00000000-0000-4000-8000-000000000002'

function makePair(): MarketPair {
    return {
        market: {
            id: '10',
            base_asset_id: '1',
            quote_asset_id: '2',
            status: 'ACTIVE',
            tick_size: '0.01',
            quantity_step: '0.001',
            min_quantity: '0.001',
        },
        base: 'BTC',
        quote: 'USD',
        baseName: 'Bitcoin',
        quoteName: 'Dollar',
        quoteDecimals: 2,
    }
}

function makeBody(key: string): OrderBody {
    return {
        market_id: '10',
        side: 'BUY',
        order_type: 'LIMIT',
        quantity: '0.005',
        price: '10.05',
        request_key: key,
    }
}

function makeOrder(overrides: Partial<Order> = {}): Order {
    return {
        id: '123',
        market_id: '10',
        side: 'BUY',
        order_type: 'LIMIT',
        status: 'OPEN',
        quantity: '0.005',
        filled_quantity: '0',
        remaining_quantity: '0.005',
        price: '10.05',
        created_at: '2026-01-02T03:04:05Z',
        updated_at: null,
        matching_pending: false,
        ...overrides,
    }
}

let sequence = 0

function nextId(name: string) {
    return `test.recovery.${sequence}.${name}`
}

beforeEach(() => {
    sequence += 1
})

describe('order recovery snapshots', () => {
    it('keeps an immutable body and an independent original pair', () => {
        const pair = makePair()
        const body = makeBody(firstKey)
        const attempt = createAttempt(pair, body)

        pair.market.status = 'INACTIVE'
        pair.base = 'ETH'
        body.price = '999'
        body.quantity = '100'

        expect(attempt.key).toBe(firstKey)
        expect(attempt.body).toEqual({
            market_id: '10',
            side: 'BUY',
            order_type: 'LIMIT',
            quantity: '0.005',
            price: '10.05',
            request_key: firstKey,
        })
        expect(attempt.pair.market.id).toBe('10')
        expect(attempt.pair.market.status).toBe('ACTIVE')
        expect(attempt.pair.base).toBe('BTC')
        expect(Object.isFrozen(attempt)).toBe(true)
        expect(Object.isFrozen(attempt.body)).toBe(true)
        expect(Object.isFrozen(attempt.pair)).toBe(true)
        expect(Object.isFrozen(attempt.pair.market)).toBe(true)
    })

    it('is stored separately for each user and rejects corrupted records', () => {
        const id = nextId('user')
        const attempt = createAttempt(makePair(), makeBody(firstKey))
        saveAttempt(`${id}.1`, attempt)

        expect(readAttempt(`${id}.1`)).toEqual(attempt)
        expect(readAttempt(`${id}.2`)).toBeUndefined()
        expect(JSON.parse(sessionStorage.getItem(`${id}.1`) ?? '{}')).toEqual(attempt)

        const broken = nextId('broken')
        sessionStorage.setItem(broken, '{')
        expect(readAttempt(broken)).toBeUndefined()

        const mismatch = nextId('mismatch')
        sessionStorage.setItem(
            mismatch,
            JSON.stringify({
                ...attempt,
                pair: { ...attempt.pair, market: { ...attempt.pair.market, id: '20' } },
            }),
        )
        expect(readAttempt(mismatch)).toBeUndefined()
    })

    it('keeps the key on unknown outcomes, ignores stale responses and completes cleanly', () => {
        const id = nextId('flow')
        const listener = vi.fn()
        const unsubscribe = subscribeEntry(id, listener)
        const pair = makePair()
        const attempt = createAttempt(pair, makeBody(firstKey))

        beginAttempt(id, attempt)
        expect(readEntry(id)).toMatchObject({
            attempt,
            error: '',
            pending: true,
        })
        expect(JSON.parse(sessionStorage.getItem(id) ?? '{}').error).toBeUndefined()

        holdAttempt(id, firstKey, 'Результат неизвестен. Проверьте список ордеров')
        expect(readEntry(id)).toMatchObject({
            error: 'Результат неизвестен. Проверьте список ордеров',
            pending: false,
        })
        expect(readAttempt(id)?.key).toBe(firstKey)
        expect(readAttempt(id)?.error).toBe('Результат неизвестен. Проверьте список ордеров')
        expect(listener).toHaveBeenCalled()

        completeAttempt(id, secondKey, { order: makeOrder(), pair })
        expect(readEntry(id).attempt?.key).toBe(firstKey)
        expect(readEntry(id).result).toBeUndefined()

        completeAttempt(id, firstKey, { order: makeOrder(), pair })
        expect(readEntry(id)).toMatchObject({
            error: '',
            pending: false,
            result: { order: makeOrder(), pair },
        })
        expect(readEntry(id).attempt).toBeUndefined()
        expect(sessionStorage.getItem(id)).toBeNull()

        unsubscribe()
    })

    it('clears the attempt only explicitly, never switching to a new key by itself', () => {
        const id = nextId('dismiss')
        const attempt = createAttempt(makePair(), makeBody(firstKey))

        beginAttempt(id, attempt)
        dismissAttempt(id, firstKey)
        expect(readEntry(id).pending).toBe(true)
        expect(readAttempt(id)?.key).toBe(firstKey)

        holdAttempt(id, firstKey, 'Результат неизвестен. Проверьте список ордеров')
        dismissAttempt(id, firstKey)
        expect(readEntry(id)).toMatchObject({
            attempt: undefined,
            error: '',
            pending: false,
            result: undefined,
        })
        expect(sessionStorage.getItem(id)).toBeNull()

        beginAttempt(id, attempt)
        rejectAttempt(id, firstKey, 'Сервер отклонил заявку')
        expect(readEntry(id)).toMatchObject({
            attempt: undefined,
            error: 'Сервер отклонил заявку',
            pending: false,
        })
        expect(sessionStorage.getItem(id)).toBeNull()
    })

    it('clears a displayed result on unmount but keeps an unresolved attempt', () => {
        const id = nextId('release')
        const pair = makePair()
        const attempt = createAttempt(pair, makeBody(firstKey))

        beginAttempt(id, attempt)
        completeAttempt(id, firstKey, { order: makeOrder(), pair })
        releaseEntry(id)
        expect(readEntry(id).result).toBeUndefined()
        expect(readEntry(id).attempt).toBeUndefined()

        beginAttempt(id, attempt)
        holdAttempt(id, firstKey, 'Результат неизвестен. Проверьте список ордеров')
        releaseEntry(id)
        expect(readAttempt(id)?.key).toBe(firstKey)
        expect(readEntry(id).error).toBe('Результат неизвестен. Проверьте список ордеров')
    })

    it('keeps the key and completes when the storage write fails', () => {
        const id = nextId('quota')
        const pair = makePair()
        const attempt = createAttempt(pair, makeBody(firstKey))
        const setItem = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
            throw new DOMException('quota', 'QuotaExceededError')
        })

        try {
            beginAttempt(id, attempt)
            expect(readEntry(id)).toMatchObject({ attempt, error: '', pending: true })
            expect(readAttempt(id)?.key).toBe(firstKey)

            completeAttempt(id, firstKey, { order: makeOrder(), pair })
            expect(readEntry(id)).toMatchObject({
                attempt: undefined,
                error: '',
                pending: false,
                result: { order: makeOrder(), pair },
            })
            expect(sessionStorage.getItem(id)).toBeNull()
        } finally {
            setItem.mockRestore()
        }
    })

    it('keeps the attempt when storage is cleared during an in-flight request', () => {
        const id = nextId('cleared')
        const pair = makePair()
        const attempt = createAttempt(pair, makeBody(firstKey))

        beginAttempt(id, attempt)
        sessionStorage.removeItem(id)
        const snapshot = readEntry(id)
        expect(snapshot).toMatchObject({ attempt, error: '', pending: true })
        expect(readAttempt(id)?.key).toBe(firstKey)
        expect(readEntry(id)).toBe(snapshot)

        completeAttempt(id, firstKey, { order: makeOrder(), pair })
        expect(readEntry(id)).toMatchObject({
            attempt: undefined,
            error: '',
            pending: false,
            result: { order: makeOrder(), pair },
        })
        expect(sessionStorage.getItem(id)).toBeNull()
    })
})
