// @vitest-environment jsdom
import type { ReactNode } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '@/shared/api/error'
import type { Order } from '../types'
import { ordersKeys, useOpenOrders, useOrder, useOrders } from './queries'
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

function setup() {
    const client = new QueryClient({
        defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    })

    function Wrapper({ children }: { children: ReactNode }) {
        return <QueryClientProvider client={client}>{children}</QueryClientProvider>
    }

    return { client, Wrapper }
}

beforeEach(() => {
    mocks.request.mockReset()
})

afterEach(() => {
    cleanup()
})

describe('useOrders', () => {
    it('requests open_only and filters rows of a backend that ignores the flag', async () => {
        mocks.request.mockResolvedValue({
            items: [
                makeOrder({ id: '1', status: 'OPEN' }),
                makeOrder({ id: '2', status: 'PARTIALLY_FILLED' }),
                makeOrder({ id: '3', status: 'FILLED' }),
                makeOrder({ id: '4', status: 'CANCELED' }),
                makeOrder({ id: '5', status: 'REJECTED' }),
            ],
            next_before: '40',
        })
        const { Wrapper } = setup()

        const { result } = renderHook(() => useOpenOrders(), { wrapper: Wrapper })
        await waitFor(() => expect(result.current.data).toBeDefined())

        expect(mocks.request).toHaveBeenCalledWith(
            'GET',
            '/orders',
            expect.objectContaining({ query: { before: undefined, open_only: true } }),
        )
        expect(result.current.data?.items.map((order) => order.id)).toEqual(['1', '2'])
        expect(result.current.data?.next_before).toBe('40')
    })

    it('keeps the cursor and before when an open page contains no open rows', async () => {
        mocks.request.mockResolvedValue({
            items: [makeOrder({ id: '4', status: 'CANCELED' })],
            next_before: '80',
        })
        const { Wrapper } = setup()

        const { result } = renderHook(() => useOpenOrders('40'), { wrapper: Wrapper })
        await waitFor(() => expect(result.current.data).toBeDefined())

        expect(mocks.request).toHaveBeenCalledWith(
            'GET',
            '/orders',
            expect.objectContaining({ query: { before: '40', open_only: true } }),
        )
        expect(result.current.data).toEqual({ items: [], next_before: '80' })
    })

    it('keeps every status in history without sending open_only', async () => {
        const page = {
            items: [
                makeOrder({ id: '11', status: 'OPEN' }),
                makeOrder({ id: '12', status: 'PARTIALLY_FILLED' }),
                makeOrder({ id: '13', status: 'FILLED' }),
                makeOrder({ id: '14', status: 'CANCELED' }),
                makeOrder({ id: '15', status: 'REJECTED' }),
            ],
            next_before: '70',
        }
        mocks.request.mockResolvedValue(page)
        const { Wrapper } = setup()

        const { result } = renderHook(() => useOrders(), { wrapper: Wrapper })
        await waitFor(() => expect(result.current.data).toBeDefined())

        expect(result.current.data).toEqual(page)
        const [, , options] = mocks.request.mock.calls[0] as [
            string,
            string,
            { query?: Record<string, unknown> } | undefined,
        ]
        expect(options?.query?.before).toBeUndefined()
        expect(options?.query).not.toHaveProperty('open_only')
    })

    it('removes a canceled order from every open page even when refresh fails', async () => {
        const first = makeOrder({ id: '1', status: 'OPEN' })
        const second = makeOrder({ id: '2', status: 'PARTIALLY_FILLED' })
        const canceled = makeOrder({
            id: '1',
            status: 'CANCELED',
            filled_quantity: '1',
            remaining_quantity: '0',
        })
        let deleted = false
        mocks.request.mockImplementation(async (method: string, endpoint: string) => {
            if (method === 'GET' && endpoint === '/orders') {
                if (deleted) {
                    throw new ApiError(503, 'DB_UNAVAILABLE', 'unavailable')
                }
                return { items: [first, second], next_before: '40' }
            }
            if (method === 'DELETE' && endpoint === '/orders/{id}') {
                deleted = true
                return canceled
            }
            throw new Error(`unexpected ${method} ${endpoint}`)
        })

        const { client, Wrapper } = setup()
        client.setQueryData(ordersKeys.open('40'), { items: [first], next_before: null })
        const { result } = renderHook(
            () => ({ open: useOpenOrders(), cancellation: useCancelOrder() }),
            { wrapper: Wrapper },
        )
        await waitFor(() => expect(result.current.open.data?.items).toHaveLength(2))

        act(() => result.current.cancellation.cancel(first))

        await waitFor(() =>
            expect(result.current.cancellation.feedback).toEqual({
                id: '1',
                kind: 'success',
                message: 'Ордер №1 отменён',
            }),
        )
        await waitFor(() => expect(result.current.open.isError).toBe(true))

        expect(client.getQueryData(ordersKeys.open(undefined))).toEqual({
            items: [second],
            next_before: '40',
        })
        expect(client.getQueryData(ordersKeys.open('40'))).toEqual({
            items: [],
            next_before: null,
        })
        expect(result.current.open.data).toEqual({ items: [second], next_before: '40' })
    })

    it('updates details and every cached history page from the DELETE response when refresh fails', async () => {
        const first = makeOrder({ id: '1', status: 'OPEN' })
        const second = makeOrder({ id: '2', status: 'PARTIALLY_FILLED' })
        const other = makeOrder({ id: '3', status: 'FILLED' })
        const canceled = makeOrder({
            id: '1',
            status: 'CANCELED',
            filled_quantity: '1',
            remaining_quantity: '0',
            updated_at: '2026-01-02T03:05:00Z',
        })
        let deleted = false
        mocks.request.mockImplementation(
            async (
                method: string,
                endpoint: string,
                options?: { query?: Record<string, unknown> },
            ) => {
                if (method === 'GET' && endpoint === '/orders') {
                    if (deleted) {
                        throw new ApiError(503, 'DB_UNAVAILABLE', 'unavailable')
                    }
                    return options?.query?.open_only === true
                        ? { items: [first, second], next_before: '40' }
                        : { items: [first, second], next_before: '70' }
                }
                if (method === 'GET' && endpoint === '/orders/{id}') {
                    if (deleted) {
                        throw new ApiError(503, 'DB_UNAVAILABLE', 'unavailable')
                    }
                    return first
                }
                if (method === 'DELETE' && endpoint === '/orders/{id}') {
                    deleted = true
                    return canceled
                }
                throw new Error(`unexpected ${method} ${endpoint}`)
            },
        )

        const { client, Wrapper } = setup()
        client.setQueryData(ordersKeys.open('40'), { items: [first], next_before: '10' })
        client.setQueryData(ordersKeys.list('40'), { items: [other, first], next_before: '20' })

        const { result } = renderHook(
            () => ({
                open: useOpenOrders(),
                history: useOrders(),
                detail: useOrder('1'),
                cancellation: useCancelOrder(),
            }),
            { wrapper: Wrapper },
        )
        await waitFor(() => {
            expect(result.current.open.data?.items).toHaveLength(2)
            expect(result.current.history.data?.items).toHaveLength(2)
            expect(result.current.detail.data).toBeDefined()
        })

        act(() => result.current.cancellation.cancel(first))

        await waitFor(() =>
            expect(result.current.cancellation.feedback).toEqual({
                id: '1',
                kind: 'success',
                message: 'Ордер №1 отменён',
            }),
        )
        await waitFor(() => {
            expect(result.current.open.isError).toBe(true)
            expect(result.current.history.isError).toBe(true)
            expect(result.current.detail.isError).toBe(true)
        })

        expect(result.current.detail.data).toEqual(canceled)
        expect(client.getQueryData(ordersKeys.detail('1'))).toEqual(canceled)
        expect(result.current.history.data).toEqual({
            items: [canceled, second],
            next_before: '70',
        })
        expect(client.getQueryData(ordersKeys.list('40'))).toEqual({
            items: [other, canceled],
            next_before: '20',
        })
        expect(result.current.open.data).toEqual({ items: [second], next_before: '40' })
        expect(client.getQueryData(ordersKeys.open('40'))).toEqual({
            items: [],
            next_before: '10',
        })

        const orders = client
            .getQueryCache()
            .findAll({ queryKey: ordersKeys.all })
            .flatMap((query) => {
                const data = query.state.data as
                    Order | { items: Order[]; next_before: string | null } | undefined
                if (!data) {
                    return []
                }
                return 'items' in data ? data.items : [data]
            })
        expect(orders.filter((order) => order.id === '1' && order.status !== 'CANCELED')).toEqual(
            [],
        )
    })

    it('ignores stale in-flight GET responses that resolve after cancellation', async () => {
        const first = makeOrder({ id: '1', status: 'OPEN' })
        const second = makeOrder({ id: '2', status: 'PARTIALLY_FILLED' })
        const canceled = makeOrder({
            id: '1',
            status: 'CANCELED',
            filled_quantity: '1',
            remaining_quantity: '0',
        })
        let resolveOrders!: (page: { items: Order[]; next_before: string | null }) => void
        const staleOrders = new Promise<{ items: Order[]; next_before: string | null }>(
            (resolve) => {
                resolveOrders = resolve
            },
        )
        let resolveDetail!: (order: Order) => void
        const staleDetail = new Promise<Order>((resolve) => {
            resolveDetail = resolve
        })
        let deleted = false
        let orderGets = 0
        let detailGets = 0
        mocks.request.mockImplementation(async (method: string, endpoint: string) => {
            if (method === 'GET' && endpoint === '/orders') {
                if (deleted) {
                    throw new ApiError(503, 'DB_UNAVAILABLE', 'unavailable')
                }
                orderGets += 1
                return staleOrders
            }
            if (method === 'GET' && endpoint === '/orders/{id}') {
                if (deleted) {
                    throw new ApiError(503, 'DB_UNAVAILABLE', 'unavailable')
                }
                detailGets += 1
                return staleDetail
            }
            if (method === 'DELETE' && endpoint === '/orders/{id}') {
                deleted = true
                return canceled
            }
            throw new Error(`unexpected ${method} ${endpoint}`)
        })

        const { client, Wrapper } = setup()
        client.setQueryData(ordersKeys.open(undefined), {
            items: [first, second],
            next_before: '40',
        })
        client.setQueryData(ordersKeys.detail('1'), first)

        const { result } = renderHook(
            () => ({
                open: useOpenOrders(),
                detail: useOrder('1'),
                cancellation: useCancelOrder(),
            }),
            { wrapper: Wrapper },
        )
        await waitFor(() => {
            expect(orderGets).toBe(1)
            expect(detailGets).toBe(1)
        })

        act(() => result.current.cancellation.cancel(first))

        await waitFor(() =>
            expect(result.current.cancellation.feedback).toEqual({
                id: '1',
                kind: 'success',
                message: 'Ордер №1 отменён',
            }),
        )

        await act(async () => {
            resolveOrders({ items: [first, second], next_before: '99' })
            resolveDetail(first)
            await staleOrders
            await staleDetail
        })
        await waitFor(() => {
            expect(result.current.open.isError).toBe(true)
            expect(result.current.detail.isError).toBe(true)
        })

        expect(client.getQueryData(ordersKeys.open(undefined))).toEqual({
            items: [second],
            next_before: '40',
        })
        expect(result.current.open.data).toEqual({ items: [second], next_before: '40' })
        expect(client.getQueryData(ordersKeys.detail('1'))).toEqual(canceled)
        expect(result.current.detail.data).toEqual(canceled)
    })
})
