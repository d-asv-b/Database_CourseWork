// @vitest-environment jsdom
import type { ReactNode } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { accountsKeys } from '@/features/accounts/hooks/queries'
import { marketKeys, useMarkets } from '@/features/market/hooks/queries'
import { ordersKeys } from '@/features/orders/hooks/queries'
import { ApiError } from '@/shared/api/error'
import type { Market, MarketCommand, NewMarket, TradingParameters } from './types'
import { useMarketMutation } from './useMarketMutation'

interface RequestOptions {
    path?: { id?: string }
    body?: Record<string, unknown>
    signal?: AbortSignal
}

type RequestFn = (method: string, endpoint: string, options?: RequestOptions) => Promise<unknown>

const mocks = vi.hoisted(() => ({
    request: vi.fn(),
    active: null as RequestFn | null,
    user: { id: '1' } as { id: string } | null,
}))

vi.mock('@/features/auth/session/useAuth', () => ({
    useAuth: () => ({ request: mocks.active, user: mocks.user }),
}))

const market: Market = {
    id: '7',
    base_asset_id: '1',
    quote_asset_id: '2',
    tick_size: '0.01',
    quantity_step: '0.001',
    min_quantity: '0.005',
    status: 'INACTIVE',
}

const activeMarket: Market = {
    ...market,
    status: 'ACTIVE',
}

const newMarket: NewMarket = {
    base_asset_id: '1',
    quote_asset_id: '2',
    tick_size: '0.01',
    quantity_step: '0.001',
    min_quantity: '0.005',
}

const parameters: TradingParameters = {
    tick_size: '0.02',
    quantity_step: '0.002',
    min_quantity: '0.004',
}

const updatedMarket: Market = {
    ...market,
    ...parameters,
}

function deferred<T>() {
    let resolve!: (value: T) => void
    let reject!: (error: unknown) => void
    const promise = new Promise<T>((onResolve, onReject) => {
        resolve = onResolve
        reject = onReject
    })

    return { promise, resolve, reject }
}

function setup(mutationRetries = false) {
    const client = new QueryClient({
        defaultOptions: {
            queries: { retry: false },
            mutations: { retry: mutationRetries ? 3 : false, retryDelay: 0 },
        },
    })

    function Wrapper({ children }: { children: ReactNode }) {
        return <QueryClientProvider client={client}>{children}</QueryClientProvider>
    }

    return { client, Wrapper }
}

function requestCall(call = 0) {
    return mocks.request.mock.calls[call] as [string, string, RequestOptions]
}

beforeEach(() => {
    mocks.request.mockReset()
    mocks.active = mocks.request as unknown as RequestFn
    mocks.user = { id: '1' }
})

afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
})

describe('useMarketMutation', () => {
    it('creates an inactive market with POST /markets and the full NewMarket body', async () => {
        const created: Market = { ...market, id: '11' }
        mocks.request.mockResolvedValue(created)
        const { client, Wrapper } = setup()
        client.setQueryData(marketKeys.markets(), [market])
        client.setQueryData(marketKeys.orderBook('7', 10), { bids: [], asks: [] })
        const { result } = renderHook(() => useMarketMutation(), { wrapper: Wrapper })
        const command: MarketCommand = { kind: 'create', values: newMarket }

        let saved: Market | undefined
        await act(async () => {
            saved = await result.current.mutateAsync(command)
        })

        expect(saved).toEqual(created)
        expect(mocks.request).toHaveBeenCalledTimes(1)
        const [method, endpoint, options] = requestCall()
        expect(method).toBe('POST')
        expect(endpoint).toBe('/markets')
        expect(options.path).toBeUndefined()
        expect(options.body).toEqual({
            base_asset_id: '1',
            quote_asset_id: '2',
            tick_size: '0.01',
            quantity_step: '0.001',
            min_quantity: '0.005',
        })
        expect(options.signal).toBeInstanceOf(AbortSignal)
        await waitFor(() => expect(result.current.isSuccess).toBe(true))
        expect(client.getQueryState(marketKeys.markets())?.isInvalidated).toBe(true)
        expect(client.getQueryState(marketKeys.orderBook('7', 10))?.isInvalidated).toBe(false)
        expect(client.getQueryState(ordersKeys.list())).toBeUndefined()
        expect(client.getQueryState(accountsKeys.all)).toBeUndefined()
    })

    it('accepts the same decimal values with different trailing zeros', async () => {
        mocks.request.mockResolvedValue({
            ...market,
            id: '11',
            tick_size: '0.0100',
            quantity_step: '0.0010',
            min_quantity: '0.005000',
        })
        const { Wrapper } = setup()
        const { result } = renderHook(() => useMarketMutation(), { wrapper: Wrapper })

        await act(async () => {
            await expect(
                result.current.mutateAsync({ kind: 'create', values: newMarket }),
            ).resolves.toMatchObject({ id: '11' })
        })
    })

    it('rejects a created market that is not inactive or has foreign fields', async () => {
        const cases: unknown[] = [
            undefined,
            null,
            'ok',
            { ...market, id: 11 },
            { ...market, id: '0' },
            { ...market, id: '9223372036854775808' },
            { ...market, base_asset_id: '9' },
            { ...market, quote_asset_id: '9' },
            { ...market, status: 'ACTIVE' },
            { ...market, status: 'PAUSED' },
            { ...market, tick_size: 0.01 },
            { ...market, tick_size: '0.011' },
            { ...market, tick_size: '0.010000000000000001' },
            { ...market, quantity_step: '0.001 ' },
            { ...market, min_quantity: '' },
            { ...market, id: '11', status: 'ACTIVE' },
        ]

        for (const response of cases) {
            mocks.request.mockReset()
            mocks.request.mockResolvedValue(response)
            const { client, Wrapper } = setup()
            client.setQueryData(marketKeys.markets(), [market])
            const { result } = renderHook(() => useMarketMutation(), { wrapper: Wrapper })

            await act(async () => {
                await expect(
                    result.current.mutateAsync({ kind: 'create', values: newMarket }),
                ).rejects.toMatchObject({ code: 'INVALID_RESPONSE' })
            })

            await waitFor(() => expect(result.current.isError).toBe(true))
            expect(result.current.isSuccess).toBe(false)
            expect(result.current.data).toBeUndefined()
            expect(result.current.error).toBeInstanceOf(ApiError)
            expect(client.getQueryState(marketKeys.markets())?.isInvalidated).toBe(true)
        }
    })

    it('updates parameters with PUT /markets/{id}/parameters and no id in the body', async () => {
        mocks.request.mockResolvedValue(updatedMarket)
        const { client, Wrapper } = setup()
        client.setQueryData(marketKeys.markets(), [market])
        const { result } = renderHook(() => useMarketMutation(), { wrapper: Wrapper })
        const command: MarketCommand = { kind: 'parameters', market, values: parameters }

        let saved: Market | undefined
        await act(async () => {
            saved = await result.current.mutateAsync(command)
        })

        expect(saved).toEqual(updatedMarket)
        const [method, endpoint, options] = requestCall()
        expect(method).toBe('PUT')
        expect(endpoint).toBe('/markets/{id}/parameters')
        expect(options.path).toEqual({ id: '7' })
        expect(typeof options.path?.id).toBe('string')
        expect(options.body).toEqual({
            tick_size: '0.02',
            quantity_step: '0.002',
            min_quantity: '0.004',
        })
        expect(Object.keys(options.body ?? {}).sort()).toEqual([
            'min_quantity',
            'quantity_step',
            'tick_size',
        ])
        expect(options.body).not.toHaveProperty('id')
        expect(options.signal).toBeInstanceOf(AbortSignal)
        expect(client.getQueryState(marketKeys.markets())?.isInvalidated).toBe(true)
    })

    it('refuses to update parameters of an active market without a request', async () => {
        const { client, Wrapper } = setup()
        client.setQueryData(marketKeys.markets(), [activeMarket])
        const { result } = renderHook(() => useMarketMutation(), { wrapper: Wrapper })

        await act(async () => {
            await expect(
                result.current.mutateAsync({
                    kind: 'parameters',
                    market: activeMarket,
                    values: parameters,
                }),
            ).rejects.toMatchObject({ code: 'MARKET_ACTIVE' })
        })

        expect(mocks.request).not.toHaveBeenCalled()
        await waitFor(() => expect(result.current.isError).toBe(true))
        expect(result.current.data).toBeUndefined()
    })

    it('rejects invalid parameter responses', async () => {
        const cases: unknown[] = [
            undefined,
            { ...updatedMarket, id: '8' },
            { ...updatedMarket, base_asset_id: '9' },
            { ...updatedMarket, status: 'ACTIVE' },
            { ...updatedMarket, tick_size: '0.03' },
            { ...updatedMarket, quantity_step: '0.02' },
            { ...updatedMarket, min_quantity: '0.04' },
        ]

        for (const response of cases) {
            mocks.request.mockReset()
            mocks.request.mockResolvedValue(response)
            const { client, Wrapper } = setup()
            client.setQueryData(marketKeys.markets(), [market])
            const { result } = renderHook(() => useMarketMutation(), { wrapper: Wrapper })

            await act(async () => {
                await expect(
                    result.current.mutateAsync({
                        kind: 'parameters',
                        market,
                        values: parameters,
                    }),
                ).rejects.toMatchObject({ code: 'INVALID_RESPONSE' })
            })

            expect(result.current.isSuccess).toBe(false)
            expect(result.current.data).toBeUndefined()
            expect(client.getQueryState(marketKeys.markets())?.isInvalidated).toBe(true)
        }
    })

    it('changes status with PUT /markets/{id}/status and invalidates trading data', async () => {
        const activated: Market = { ...market, status: 'ACTIVE' }
        mocks.request.mockResolvedValue(activated)
        const { client, Wrapper } = setup()
        client.setQueryData(marketKeys.markets(), [market])
        client.setQueryData(marketKeys.orderBook('7', 10), { bids: [], asks: [] })
        client.setQueryData(marketKeys.orderBook('8', 10), { bids: [], asks: [] })
        client.setQueryData(ordersKeys.list(), { items: [], next_before: null })
        client.setQueryData(accountsKeys.all, [])
        const { result } = renderHook(() => useMarketMutation(), { wrapper: Wrapper })
        const command: MarketCommand = { kind: 'status', market, status: 'ACTIVE' }

        let saved: Market | undefined
        await act(async () => {
            saved = await result.current.mutateAsync(command)
        })

        expect(saved).toEqual(activated)
        expect(client.getQueryData(marketKeys.markets())).toEqual([activated])
        const [method, endpoint, options] = requestCall()
        expect(method).toBe('PUT')
        expect(endpoint).toBe('/markets/{id}/status')
        expect(options.path).toEqual({ id: '7' })
        expect(options.body).toEqual({ status: 'ACTIVE' })
        expect(options.signal).toBeInstanceOf(AbortSignal)
        await waitFor(() =>
            expect(client.getQueryState(marketKeys.markets())?.isInvalidated).toBe(true),
        )
        expect(client.getQueryState(marketKeys.orderBook('7', 10))?.isInvalidated).toBe(true)
        expect(client.getQueryState(ordersKeys.list())?.isInvalidated).toBe(true)
        expect(client.getQueryState(accountsKeys.all)?.isInvalidated).toBe(true)
        expect(client.getQueryState(marketKeys.orderBook('8', 10))?.isInvalidated).toBe(false)
    })

    it('rejects status responses with the wrong status, market or parameters', async () => {
        const cases: unknown[] = [
            undefined,
            { ...market, status: 'INACTIVE' },
            { ...market, id: '8', status: 'ACTIVE' },
            { ...market, quote_asset_id: '9', status: 'ACTIVE' },
            { ...market, status: 'ACTIVE', tick_size: '0.02' },
        ]

        for (const response of cases) {
            mocks.request.mockReset()
            mocks.request.mockResolvedValue(response)
            const { client, Wrapper } = setup()
            client.setQueryData(marketKeys.markets(), [market])
            const { result } = renderHook(() => useMarketMutation(), { wrapper: Wrapper })

            await act(async () => {
                await expect(
                    result.current.mutateAsync({ kind: 'status', market, status: 'ACTIVE' }),
                ).rejects.toMatchObject({ code: 'INVALID_RESPONSE' })
            })

            expect(result.current.isSuccess).toBe(false)
            expect(result.current.data).toBeUndefined()
            expect(client.getQueryState(marketKeys.markets())?.isInvalidated).toBe(true)
        }
    })

    it('does not retry network failures and still invalidates markets', async () => {
        const failure = new ApiError(0, 'NETWORK_ERROR', 'offline')
        mocks.request.mockRejectedValue(failure)
        const { client, Wrapper } = setup(true)
        client.setQueryData(marketKeys.markets(), [market])
        const { result } = renderHook(() => useMarketMutation(), { wrapper: Wrapper })

        await act(async () => {
            await expect(
                result.current.mutateAsync({ kind: 'create', values: newMarket }),
            ).rejects.toBe(failure)
        })

        expect(mocks.request).toHaveBeenCalledTimes(1)
        await waitFor(() => expect(result.current.isError).toBe(true))
        expect(result.current.error).toBe(failure)
        expect(client.getQueryState(marketKeys.markets())?.isInvalidated).toBe(true)
    })

    it('refuses to mutate without an active session', async () => {
        mocks.active = null
        const { client, Wrapper } = setup()
        client.setQueryData(marketKeys.markets(), [market])
        const invalidate = vi.spyOn(client, 'invalidateQueries')
        const { result } = renderHook(() => useMarketMutation(), { wrapper: Wrapper })

        await act(async () => {
            await expect(
                result.current.mutateAsync({ kind: 'create', values: newMarket }),
            ).rejects.toMatchObject({ code: 'SESSION_CLOSED' })
        })

        expect(mocks.request).not.toHaveBeenCalled()
        expect(invalidate).not.toHaveBeenCalled()
    })

    it('cancels an in-flight markets load and replaces it with fresh data after create', async () => {
        const created: Market = { ...market, id: '11' }
        const firstMarkets = deferred<{ items: Market[]; next_after: string | null }>()
        let marketsCalls = 0
        mocks.request.mockImplementation(async (method: string, endpoint: string) => {
            if (method === 'GET' && endpoint === '/markets') {
                marketsCalls += 1
                if (marketsCalls === 1) {
                    return firstMarkets.promise
                }
                return { items: [market, created], next_after: null }
            }
            if (method === 'POST' && endpoint === '/markets') {
                return created
            }
            throw new Error(`unexpected ${method} ${endpoint}`)
        })
        const { Wrapper } = setup()
        const { result } = renderHook(
            () => ({ mutation: useMarketMutation(), markets: useMarkets() }),
            {
                wrapper: Wrapper,
            },
        )

        await waitFor(() => expect(marketsCalls).toBe(1))
        expect(result.current.markets.isFetching).toBe(true)

        await act(async () => {
            await result.current.mutation.mutateAsync({ kind: 'create', values: newMarket })
        })

        await waitFor(() => expect(marketsCalls).toBe(2))
        await waitFor(() =>
            expect(result.current.markets.data?.map((item) => item.id)).toEqual(['7', '11']),
        )

        await act(async () => {
            firstMarkets.resolve({ items: [market], next_after: null })
            await firstMarkets.promise
        })

        expect(result.current.markets.data?.map((item) => item.id)).toEqual(['7', '11'])
    })

    it('settles a successful mutation while the background markets GET hangs and reflects confirmed data', async () => {
        const created: Market = { ...market, id: '11' }
        const firstMarkets = deferred<{ items: Market[]; next_after: string | null }>()
        const refreshedMarkets = deferred<{ items: Market[]; next_after: string | null }>()
        let marketsCalls = 0
        mocks.request.mockImplementation(async (method: string, endpoint: string) => {
            if (method === 'GET' && endpoint === '/markets') {
                marketsCalls += 1
                return marketsCalls === 1 ? firstMarkets.promise : refreshedMarkets.promise
            }
            if (method === 'POST' && endpoint === '/markets') {
                return created
            }
            throw new Error(`unexpected ${method} ${endpoint}`)
        })
        const { client, Wrapper } = setup()
        client.setQueryData(marketKeys.markets(), [market])
        const { result } = renderHook(
            () => ({ mutation: useMarketMutation(), markets: useMarkets() }),
            { wrapper: Wrapper },
        )

        await waitFor(() => expect(marketsCalls).toBe(1))

        await act(async () => {
            await result.current.mutation.mutateAsync({ kind: 'create', values: newMarket })
        })

        await waitFor(() => expect(result.current.mutation.isSuccess).toBe(true))
        expect(result.current.markets.data?.map((item) => item.id)).toEqual(['7', '11'])
        expect(client.getQueryState(marketKeys.markets())?.isInvalidated).toBe(true)
        await waitFor(() => expect(marketsCalls).toBe(2))
    })

    it('settles a failed mutation while the background markets GET hangs without optimistic changes', async () => {
        const failure = new ApiError(503, 'DB_UNAVAILABLE', 'unavailable')
        const firstMarkets = deferred<{ items: Market[]; next_after: string | null }>()
        const refreshedMarkets = deferred<{ items: Market[]; next_after: string | null }>()
        let marketsCalls = 0
        mocks.request.mockImplementation(async (method: string, endpoint: string) => {
            if (method === 'GET' && endpoint === '/markets') {
                marketsCalls += 1
                return marketsCalls === 1 ? firstMarkets.promise : refreshedMarkets.promise
            }
            if (method === 'PUT' && endpoint === '/markets/{id}/status') {
                return Promise.reject(failure)
            }
            throw new Error(`unexpected ${method} ${endpoint}`)
        })
        const { client, Wrapper } = setup()
        client.setQueryData(marketKeys.markets(), [market])
        const { result } = renderHook(
            () => ({ mutation: useMarketMutation(), markets: useMarkets() }),
            { wrapper: Wrapper },
        )

        await waitFor(() => expect(marketsCalls).toBe(1))

        await act(async () => {
            await expect(
                result.current.mutation.mutateAsync({
                    kind: 'status',
                    market,
                    status: 'ACTIVE',
                }),
            ).rejects.toBe(failure)
        })

        await waitFor(() => expect(result.current.mutation.isError).toBe(true))
        expect(result.current.markets.data).toEqual([market])
        expect(client.getQueryState(marketKeys.markets())?.isInvalidated).toBe(true)
        await waitFor(() => expect(marketsCalls).toBe(2))
    })

    it('updates an existing catalog without duplicates or creating an incomplete one', async () => {
        const created: Market = { ...market, id: '11' }
        mocks.request.mockResolvedValue(created)

        const populated = setup()
        populated.client.setQueryData(marketKeys.markets(), [market, created])
        const first = renderHook(() => useMarketMutation(), { wrapper: populated.Wrapper })
        await act(async () => {
            await first.result.current.mutateAsync({ kind: 'create', values: newMarket })
        })
        expect(populated.client.getQueryData(marketKeys.markets())).toEqual([market, created])

        const empty = setup()
        const second = renderHook(() => useMarketMutation(), { wrapper: empty.Wrapper })
        await act(async () => {
            await second.result.current.mutateAsync({ kind: 'create', values: newMarket })
        })
        expect(empty.client.getQueryState(marketKeys.markets())).toBeUndefined()
    })

    it('does not touch the next session cache when an old mutation settles', async () => {
        const pendingStatus = deferred<Market>()
        const oldRequest = vi.fn<RequestFn>(() => pendingStatus.promise)
        mocks.active = oldRequest
        const { client, Wrapper } = setup()
        const { result, rerender } = renderHook(() => useMarketMutation(), { wrapper: Wrapper })

        let pending!: Promise<Market>
        act(() => {
            pending = result.current.mutateAsync({
                kind: 'status',
                market,
                status: 'ACTIVE',
            })
        })
        await waitFor(() => expect(oldRequest).toHaveBeenCalledTimes(1))

        const newRequest = vi.fn<RequestFn>()
        mocks.active = newRequest
        mocks.user = { id: '2' }
        rerender()
        client.setQueryData(marketKeys.markets(), [activeMarket])
        const cancel = vi.spyOn(client, 'cancelQueries')
        const invalidate = vi.spyOn(client, 'invalidateQueries')

        await act(async () => {
            pendingStatus.resolve(activeMarket)
            await pending
        })

        expect(cancel).not.toHaveBeenCalled()
        expect(invalidate).not.toHaveBeenCalled()
        expect(client.getQueryState(marketKeys.markets())?.isInvalidated).toBe(false)
        expect(client.getQueryData(marketKeys.markets())).toEqual([activeMarket])

        const created: Market = { ...market, id: '11' }
        newRequest.mockResolvedValue(created)
        await act(async () => {
            await result.current.mutateAsync({ kind: 'create', values: newMarket })
        })
        expect(oldRequest).toHaveBeenCalledTimes(1)
        expect(newRequest).toHaveBeenCalledTimes(1)
        expect(newRequest.mock.calls[0]?.[0]).toBe('POST')
        await waitFor(() =>
            expect(client.getQueryState(marketKeys.markets())?.isInvalidated).toBe(true),
        )
    })
})
