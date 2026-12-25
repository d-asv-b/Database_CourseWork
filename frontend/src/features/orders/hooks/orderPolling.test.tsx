// @vitest-environment jsdom
import type { ReactNode } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Order, OrderList } from '../types'
import { ordersKeys, useOpenOrders, useOrder, useOrders } from './queries'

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

function page(items: Order[] = [makeOrder()], nextBefore: string | null = null): OrderList {
    return { items, next_before: nextBefore }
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

beforeEach(() => {
    vi.useFakeTimers()
    mocks.request.mockReset()
})

afterEach(() => {
    cleanup()
    vi.clearAllTimers()
    vi.useRealTimers()
})

function expectSignal(call: unknown) {
    const options = call as [string, string, { signal?: AbortSignal } | undefined]
    expect(options[2]?.signal).toBeInstanceOf(AbortSignal)
}

describe('orders polling', () => {
    it('keeps the key contract and exposes listAll as the list prefix', () => {
        expect(ordersKeys.all).toEqual(['orders'])
        expect(ordersKeys.listAll).toEqual(['orders', 'list'])
        expect(ordersKeys.list()).toEqual(['orders', 'list', undefined])
        expect(ordersKeys.list('40')).toEqual(['orders', 'list', '40'])
        expect(ordersKeys.open()).toEqual(['orders', 'open', undefined])
        expect(ordersKeys.openAll).toEqual(['orders', 'open'])
        expect(ordersKeys.detail('7')).toEqual(['orders', 'detail', '7'])
    })

    it('refetches open orders every 3000 ms and forwards AbortSignal', async () => {
        mocks.request.mockResolvedValue(page())
        const { Wrapper } = setup()

        const { result } = renderHook(() => useOpenOrders(), { wrapper: Wrapper })
        await settle()

        expect(result.current.data).toEqual(page())
        expect(mocks.request).toHaveBeenCalledTimes(1)
        expectSignal(mocks.request.mock.calls[0])
        expect(mocks.request.mock.calls[0]).toEqual([
            'GET',
            '/orders',
            expect.objectContaining({ query: { before: undefined, open_only: true } }),
        ])

        await settle(2999)
        expect(mocks.request).toHaveBeenCalledTimes(1)

        await settle(1)
        expect(mocks.request).toHaveBeenCalledTimes(2)
        expectSignal(mocks.request.mock.calls[1])

        await settle(3000)
        expect(mocks.request).toHaveBeenCalledTimes(3)
    })

    it('refetches open pages with a cursor every 3000 ms', async () => {
        mocks.request.mockResolvedValue(page([makeOrder({ id: '2' })], null))
        const { Wrapper } = setup()

        renderHook(() => useOpenOrders('40'), { wrapper: Wrapper })
        await settle()

        expect(mocks.request).toHaveBeenCalledTimes(1)
        expect(mocks.request.mock.calls[0]).toEqual([
            'GET',
            '/orders',
            expect.objectContaining({ query: { before: '40', open_only: true } }),
        ])

        await settle(3000)
        expect(mocks.request).toHaveBeenCalledTimes(2)
        expect(mocks.request.mock.calls[1]).toEqual([
            'GET',
            '/orders',
            expect.objectContaining({ query: { before: '40', open_only: true } }),
        ])
    })

    it('polls details every 3000 ms until a final status', async () => {
        let status: Order['status'] = 'OPEN'
        mocks.request.mockImplementation(async () => makeOrder({ id: '7', status }))
        const { Wrapper } = setup()

        const { result } = renderHook(() => useOrder('7'), { wrapper: Wrapper })
        await settle()

        expect(result.current.data?.status).toBe('OPEN')
        expect(mocks.request).toHaveBeenCalledTimes(1)
        expectSignal(mocks.request.mock.calls[0])
        expect(mocks.request).toHaveBeenCalledWith(
            'GET',
            '/orders/{id}',
            expect.objectContaining({ path: { id: '7' } }),
        )

        status = 'PARTIALLY_FILLED'
        await settle(2999)
        expect(mocks.request).toHaveBeenCalledTimes(1)
        await settle(1)
        expect(mocks.request).toHaveBeenCalledTimes(2)
        await settle(1)
        expect(result.current.data?.status).toBe('PARTIALLY_FILLED')

        status = 'CANCELED'
        await settle(3000)
        expect(mocks.request).toHaveBeenCalledTimes(3)
        await settle(1)
        expect(result.current.data?.status).toBe('CANCELED')
        expectSignal(mocks.request.mock.calls[2])

        await settle(9000)
        expect(mocks.request).toHaveBeenCalledTimes(3)
    })

    it.each(['FILLED', 'CANCELED', 'REJECTED'] as const)(
        'does not poll details after the %s final status',
        async (status) => {
            mocks.request.mockResolvedValue(makeOrder({ id: '7', status }))
            const { Wrapper } = setup()

            const { result } = renderHook(() => useOrder('7'), { wrapper: Wrapper })
            await settle()

            expect(result.current.data?.status).toBe(status)
            expect(mocks.request).toHaveBeenCalledTimes(1)

            await settle(9000)
            expect(mocks.request).toHaveBeenCalledTimes(1)
        },
    )

    it('refetches history on mount without starting a timer', async () => {
        mocks.request
            .mockResolvedValueOnce(page([makeOrder({ id: '1', status: 'FILLED' })]))
            .mockResolvedValueOnce(page([makeOrder({ id: '2', status: 'CANCELED' })]))
        const { client, Wrapper } = setup(60_000)
        client.setQueryData(
            ordersKeys.list(),
            page([makeOrder({ id: 'cached', status: 'FILLED' })]),
        )

        const first = renderHook(() => useOrders(), { wrapper: Wrapper })
        await settle()

        expect(mocks.request).toHaveBeenCalledTimes(1)
        expectSignal(mocks.request.mock.calls[0])
        expect(mocks.request.mock.calls[0]?.[2]).toEqual(
            expect.objectContaining({ query: { before: undefined } }),
        )
        expect(first.result.current.data?.items[0]?.id).toBe('1')

        await settle(9000)
        expect(mocks.request).toHaveBeenCalledTimes(1)

        first.unmount()
        const second = renderHook(() => useOrders(), { wrapper: Wrapper })
        await settle()

        expect(mocks.request).toHaveBeenCalledTimes(2)
        expect(second.result.current.data?.items[0]?.id).toBe('2')

        await settle(9000)
        expect(mocks.request).toHaveBeenCalledTimes(2)
    })
})
