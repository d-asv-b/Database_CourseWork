// @vitest-environment jsdom
import type { ReactNode } from 'react'
import { QueryClient, QueryClientProvider, focusManager } from '@tanstack/react-query'
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { accountsKeys } from '@/features/accounts/hooks/queries'
import { marketKeys } from '@/features/market/hooks/queries'
import type { Order, OrderList } from '../types'
import { ordersKeys, useOpenOrders, useOrders } from './queries'
import { useCancelOrder } from './useCancelOrder'

const mocks = vi.hoisted(() => ({ request: vi.fn() }))

vi.mock('@/features/auth/session/useAuth', () => ({
    useAuth: () => ({ request: mocks.request }),
}))

function makeOrder(overrides: Partial<Order> = {}): Order {
    return {
        id: '1',
        market_id: '10',
        side: 'BUY',
        order_type: 'LIMIT',
        status: 'OPEN',
        quantity: '1',
        filled_quantity: '0',
        remaining_quantity: '1',
        price: '100',
        created_at: '2026-01-02T03:04:05Z',
        updated_at: null,
        matching_pending: false,
        ...overrides,
    }
}

function page(items: Order[] = [makeOrder()]): OrderList {
    return { items, next_before: null }
}

function setup(staleTime?: number) {
    const client = new QueryClient({
        defaultOptions: {
            queries: { retry: false, staleTime },
            mutations: { retry: false },
        },
    })

    function Wrapper({ children }: { children: ReactNode }) {
        return <QueryClientProvider client={client}>{children}</QueryClientProvider>
    }

    return { client, Wrapper }
}

async function settle(ms = 0) {
    await act(async () => {
        await vi.advanceTimersByTimeAsync(ms)
    })
}

describe('orders synchronization', () => {
    beforeEach(() => {
        mocks.request.mockReset()
    })

    afterEach(() => {
        cleanup()
    })

    it('refetches history on invalidation even while cached data is fresh', async () => {
        mocks.request
            .mockResolvedValueOnce(page([makeOrder({ id: '1', status: 'FILLED' })]))
            .mockResolvedValueOnce(page([makeOrder({ id: '2', status: 'CANCELED' })]))
        const { client, Wrapper } = setup(60_000)

        const { result } = renderHook(() => useOrders(), { wrapper: Wrapper })
        await waitFor(() => expect(result.current.data?.items[0]?.id).toBe('1'))
        expect(mocks.request).toHaveBeenCalledTimes(1)

        await act(async () => {
            await client.invalidateQueries({ queryKey: ordersKeys.all })
        })

        await waitFor(() => expect(result.current.data?.items[0]?.id).toBe('2'))
        expect(mocks.request).toHaveBeenCalledTimes(2)
        expect(mocks.request.mock.calls[1]?.[0]).toBe('GET')
        expect(mocks.request.mock.calls[1]?.[1]).toBe('/orders')
    })

    it('invalidates the original market pair on DELETE, regardless of list params or response market', async () => {
        const order = makeOrder({ id: '1', market_id: '10' })
        const canceled = makeOrder({
            id: '1',
            market_id: '20',
            status: 'CANCELED',
            filled_quantity: '1',
            remaining_quantity: '0',
        })
        mocks.request.mockImplementation(async (method: string, endpoint: string) => {
            if (method === 'DELETE' && endpoint === '/orders/{id}') {
                return canceled
            }
            throw new Error(`unexpected ${method} ${endpoint}`)
        })

        const { client, Wrapper } = setup()
        const original = {
            book: marketKeys.orderBook('10', 25),
            trades: marketKeys.recentTrades('10', 50),
            candles: marketKeys.candles('10', '1h'),
        }
        const other = {
            book: marketKeys.orderBook('20', 25),
            trades: marketKeys.recentTrades('20', 50),
            candles: marketKeys.candles('20', '1h'),
        }
        for (const key of [...Object.values(original), ...Object.values(other)]) {
            client.setQueryData(key, { items: [] })
        }
        client.setQueryData(accountsKeys.all, [])
        const invalidate = vi.spyOn(client, 'invalidateQueries')

        const { result } = renderHook(() => useCancelOrder(), { wrapper: Wrapper })
        act(() => result.current.cancel(order))

        await waitFor(() =>
            expect(result.current.feedback).toEqual({
                id: '1',
                kind: 'success',
                message: 'Ордер №1 отменён',
            }),
        )
        await waitFor(() => expect(client.getQueryState(original.book)?.isInvalidated).toBe(true))

        expect(mocks.request).toHaveBeenCalledWith(
            'DELETE',
            '/orders/{id}',
            expect.objectContaining({ path: { id: '1' } }),
        )
        expect(invalidate).toHaveBeenCalledWith({ queryKey: ordersKeys.all })
        expect(invalidate).toHaveBeenCalledWith({ queryKey: accountsKeys.all })
        expect(invalidate).toHaveBeenCalledWith({ queryKey: marketKeys.orderBook('10') })
        expect(invalidate).toHaveBeenCalledWith({ queryKey: marketKeys.recentTrades('10') })
        expect(invalidate).toHaveBeenCalledWith({ queryKey: marketKeys.marketCandles('10') })
        expect(client.getQueryState(original.trades)?.isInvalidated).toBe(true)
        expect(client.getQueryState(original.candles)?.isInvalidated).toBe(true)
        expect(client.getQueryState(other.book)?.isInvalidated).toBe(false)
        expect(client.getQueryState(other.trades)?.isInvalidated).toBe(false)
        expect(client.getQueryState(other.candles)?.isInvalidated).toBe(false)
        expect(client.getQueryState(accountsKeys.all)?.isInvalidated).toBe(true)
    })
})

describe('open orders focus synchronization', () => {
    beforeEach(() => {
        vi.useFakeTimers()
        mocks.request.mockReset()
        focusManager.setFocused(true)
    })

    afterEach(() => {
        cleanup()
        vi.clearAllTimers()
        focusManager.setFocused(undefined)
        vi.useRealTimers()
    })

    it('polls open orders every 3000 ms, pauses in background and resumes on focus', async () => {
        mocks.request.mockResolvedValue(page([]))
        const { Wrapper } = setup()

        renderHook(() => useOpenOrders(), { wrapper: Wrapper })
        await settle()
        expect(mocks.request).toHaveBeenCalledTimes(1)

        await settle(2999)
        expect(mocks.request).toHaveBeenCalledTimes(1)
        await settle(1)
        expect(mocks.request).toHaveBeenCalledTimes(2)

        act(() => focusManager.setFocused(false))
        await settle(9000)
        expect(mocks.request).toHaveBeenCalledTimes(2)

        act(() => focusManager.setFocused(true))
        await settle()
        expect(mocks.request).toHaveBeenCalledTimes(3)

        await settle(2999)
        expect(mocks.request).toHaveBeenCalledTimes(3)
        await settle(1)
        expect(mocks.request).toHaveBeenCalledTimes(4)
    })
})
