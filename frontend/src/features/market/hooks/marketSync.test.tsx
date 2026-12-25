// @vitest-environment jsdom
import type { ReactNode } from 'react'
import { QueryClient, QueryClientProvider, focusManager } from '@tanstack/react-query'
import { act, cleanup, render, renderHook } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { marketKeys, useCandles, useMarkets, useOrderBook, useRecentTrades } from './queries'
import { useMarketSelection } from './useMarketSelection'

const mocks = vi.hoisted(() => ({ request: vi.fn() }))

vi.mock('@/features/auth/session/useAuth', () => ({
    useAuth: () => ({ request: mocks.request }),
}))

function setup() {
    const client = new QueryClient({
        defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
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

function callsFor(endpoint: string) {
    return mocks.request.mock.calls.filter(([, called]) => called === endpoint)
}

function lastSignal(call: unknown) {
    return (call as [string, string, { signal?: AbortSignal }])[2]?.signal
}

function expectSignal(call: unknown) {
    expect(lastSignal(call)).toBeInstanceOf(AbortSignal)
}

function asset(id: string, symbol: string) {
    return { id, symbol, name: symbol, decimals: 8 }
}

function market(id: string, baseId = '1', quoteId = '2') {
    return {
        id,
        base_asset_id: baseId,
        quote_asset_id: quoteId,
        status: 'ACTIVE',
        tick_size: '0.01',
        quantity_step: '0.001',
        min_quantity: '0.001',
    }
}

function respondEmpty() {
    mocks.request.mockImplementation(async (_method: string, endpoint: string) => {
        if (endpoint === '/assets' || endpoint === '/markets') {
            return { items: [], next_after: null }
        }
        return { items: [] }
    })
}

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

describe('market synchronization', () => {
    it('polls the order book and recent trades every 2000 ms with AbortSignal', async () => {
        respondEmpty()
        const { Wrapper } = setup()

        const { result } = renderHook(
            () => ({
                book: useOrderBook('10'),
                trades: useRecentTrades('10'),
            }),
            { wrapper: Wrapper },
        )
        await settle()

        expect(result.current.book.data).toEqual({ items: [] })
        expect(result.current.trades.data).toEqual({ items: [] })
        expect(callsFor('/markets/{id}/order-book')).toHaveLength(1)
        expect(callsFor('/markets/{id}/trades')).toHaveLength(1)
        expectSignal(callsFor('/markets/{id}/order-book')[0])
        expectSignal(callsFor('/markets/{id}/trades')[0])

        await settle(1999)
        expect(callsFor('/markets/{id}/order-book')).toHaveLength(1)
        expect(callsFor('/markets/{id}/trades')).toHaveLength(1)

        await settle(1)
        expect(callsFor('/markets/{id}/order-book')).toHaveLength(2)
        expect(callsFor('/markets/{id}/trades')).toHaveLength(2)

        await settle(2000)
        expect(callsFor('/markets/{id}/order-book')).toHaveLength(3)
        expect(callsFor('/markets/{id}/trades')).toHaveLength(3)
    })

    it('polls candles every 10000 ms', async () => {
        respondEmpty()
        const { Wrapper } = setup()

        const { result } = renderHook(() => useCandles('10', '15m'), { wrapper: Wrapper })
        await settle()

        expect(result.current.data).toEqual({ items: [] })
        expect(callsFor('/markets/{id}/candles')).toHaveLength(1)
        expectSignal(callsFor('/markets/{id}/candles')[0])

        await settle(9999)
        expect(callsFor('/markets/{id}/candles')).toHaveLength(1)

        await settle(1)
        expect(callsFor('/markets/{id}/candles')).toHaveLength(2)

        await settle(10_000)
        expect(callsFor('/markets/{id}/candles')).toHaveLength(3)
    })

    it('polls markets every 30000 ms', async () => {
        respondEmpty()
        const { Wrapper } = setup()

        const { result } = renderHook(() => useMarkets(), { wrapper: Wrapper })
        await settle()

        expect(result.current.data).toEqual([])
        expect(callsFor('/markets')).toHaveLength(1)
        expectSignal(callsFor('/markets')[0])

        await settle(29_999)
        expect(callsFor('/markets')).toHaveLength(1)

        await settle(1)
        expect(callsFor('/markets')).toHaveLength(2)

        await settle(30_000)
        expect(callsFor('/markets')).toHaveLength(3)
    })

    it('does not overlap requests while a polled GET is still pending', async () => {
        let resolve!: (value: unknown) => void
        mocks.request.mockImplementation(
            () =>
                new Promise((resolveRequest) => {
                    resolve = resolveRequest
                }),
        )
        const { Wrapper } = setup()

        const { result } = renderHook(() => useOrderBook('10'), { wrapper: Wrapper })
        await settle()

        expect(mocks.request).toHaveBeenCalledTimes(1)

        await settle(6000)
        expect(mocks.request).toHaveBeenCalledTimes(1)

        await act(async () => {
            resolve({ items: [] })
            await Promise.resolve()
        })
        await settle()
        expect(result.current.data).toEqual({ items: [] })

        await settle(2000)
        expect(mocks.request).toHaveBeenCalledTimes(2)
    })

    it('pauses live polling while unfocused and refreshes on focus', async () => {
        respondEmpty()
        const { Wrapper } = setup()

        const { result } = renderHook(() => useOrderBook('10'), { wrapper: Wrapper })
        await settle()
        expect(callsFor('/markets/{id}/order-book')).toHaveLength(1)

        act(() => focusManager.setFocused(false))
        await settle(6000)
        expect(callsFor('/markets/{id}/order-book')).toHaveLength(1)

        act(() => focusManager.setFocused(true))
        await settle()
        expect(callsFor('/markets/{id}/order-book')).toHaveLength(2)
        expect(result.current.data).toEqual({ items: [] })

        await settle(1999)
        expect(callsFor('/markets/{id}/order-book')).toHaveLength(2)
        await settle(1)
        expect(callsFor('/markets/{id}/order-book')).toHaveLength(3)
    })

    it('aborts the previous market GET on switch and ignores a late response', async () => {
        const requests = new Map<
            string,
            { signal?: AbortSignal; resolve: (value: unknown) => void }
        >()
        mocks.request.mockImplementation(
            async (
                _method: string,
                endpoint: string,
                options?: { path?: { id?: string }; signal?: AbortSignal },
            ) => {
                expect(endpoint).toBe('/markets/{id}/order-book')
                const id = options?.path?.id ?? ''
                return new Promise((resolve) => {
                    requests.set(id, { signal: options?.signal, resolve })
                })
            },
        )
        const { client, Wrapper } = setup()

        const { result, rerender } = renderHook(({ id }: { id: string }) => useOrderBook(id), {
            initialProps: { id: '10' },
            wrapper: Wrapper,
        })
        await settle()

        const first = requests.get('10')
        expect(first?.signal).toBeInstanceOf(AbortSignal)
        expect(first?.signal?.aborted).toBe(false)

        rerender({ id: '11' })
        await settle()

        const second = requests.get('11')
        expect(second?.signal).toBeInstanceOf(AbortSignal)
        expect(first?.signal?.aborted).toBe(true)
        expect(second?.signal?.aborted).toBe(false)

        await act(async () => {
            second?.resolve({ items: [{ market: '11' }] })
            await Promise.resolve()
        })
        await settle()
        expect(result.current.data).toEqual({ items: [{ market: '11' }] })

        await act(async () => {
            first?.resolve({ items: [{ market: '10' }] })
            await Promise.resolve()
        })
        await settle()

        expect(result.current.data).toEqual({ items: [{ market: '11' }] })
        expect(client.getQueryState(marketKeys.orderBook('10', 10))?.error).toBeNull()
        expect(client.getQueryState(marketKeys.orderBook('10', 10))?.data).toBeUndefined()
    })

    it('does not surface an abort of the previous market GET as a user error', async () => {
        const signals: Record<string, AbortSignal | undefined> = {}
        mocks.request.mockImplementation(
            async (
                _method: string,
                endpoint: string,
                options?: { path?: { id?: string }; signal?: AbortSignal },
            ) => {
                expect(endpoint).toBe('/markets/{id}/order-book')
                const id = options?.path?.id ?? ''
                signals[id] = options?.signal
                if (id === '10') {
                    return new Promise((_, reject) => {
                        options?.signal?.addEventListener(
                            'abort',
                            () =>
                                reject(
                                    new DOMException('The operation was aborted.', 'AbortError'),
                                ),
                            { once: true },
                        )
                    })
                }
                return { items: [] }
            },
        )
        const { client, Wrapper } = setup()

        const { result, rerender } = renderHook(({ id }: { id: string }) => useOrderBook(id), {
            initialProps: { id: '10' },
            wrapper: Wrapper,
        })
        await settle()

        rerender({ id: '11' })
        await settle()

        expect(signals['10']?.aborted).toBe(true)
        expect(result.current.isError).toBe(false)
        expect(result.current.error).toBeNull()
        expect(result.current.data).toEqual({ items: [] })
        expect(client.getQueryState(marketKeys.orderBook('10', 10))?.error).toBeNull()
        expect(client.getQueryState(marketKeys.orderBook('10', 10))?.status).not.toBe('error')
    })

    it('cancels the previous market GET through useMarketSelection switching', async () => {
        const bookRequests = new Map<
            string,
            { signal?: AbortSignal; resolve: (value: unknown) => void }
        >()
        mocks.request.mockImplementation(
            async (
                _method: string,
                endpoint: string,
                options?: { path?: { id?: string }; signal?: AbortSignal },
            ) => {
                if (endpoint === '/assets') {
                    return {
                        items: [asset('1', 'BTC'), asset('2', 'USDT')],
                        next_after: null,
                    }
                }
                if (endpoint === '/markets') {
                    return { items: [market('10'), market('11')], next_after: null }
                }
                if (endpoint === '/markets/{id}/order-book') {
                    const id = options?.path?.id ?? ''
                    return new Promise((resolve) => {
                        bookRequests.set(id, { signal: options?.signal, resolve })
                    })
                }
                throw new Error(`unexpected ${endpoint}`)
            },
        )
        const { client } = setup()
        let selection: ReturnType<typeof useMarketSelection> | undefined
        let book: ReturnType<typeof useOrderBook> | undefined

        function BookProbe({ id }: { id: string }) {
            book = useOrderBook(id)
            return null
        }

        function TerminalProbe() {
            selection = useMarketSelection()
            if (selection.status !== 'ready') {
                return null
            }
            return <BookProbe id={selection.selected.market.id} />
        }

        render(
            <QueryClientProvider client={client}>
                <MemoryRouter initialEntries={['/trade?market=10']}>
                    <TerminalProbe />
                </MemoryRouter>
            </QueryClientProvider>,
        )

        await settle()
        await settle()
        await settle()

        expect(selection?.status).toBe('ready')
        expect(selection?.status === 'ready' ? selection.selected.market.id : null).toBe('10')
        const first = bookRequests.get('10')
        expect(first?.signal).toBeInstanceOf(AbortSignal)
        expect(first?.signal?.aborted).toBe(false)

        act(() => {
            if (selection && selection.status === 'ready') {
                selection.selectMarket('11')
            }
        })
        await settle()
        await settle()

        const second = bookRequests.get('11')
        expect(second?.signal).toBeInstanceOf(AbortSignal)
        expect(first?.signal?.aborted).toBe(true)
        expect(second?.signal?.aborted).toBe(false)

        await act(async () => {
            second?.resolve({ items: [{ market: '11' }] })
            await Promise.resolve()
        })
        await settle()
        expect(book?.data).toEqual({ items: [{ market: '11' }] })

        await act(async () => {
            first?.resolve({ items: [{ market: '10' }] })
            await Promise.resolve()
        })
        await settle()

        expect(book?.data).toEqual({ items: [{ market: '11' }] })
        expect(book?.isError).toBe(false)
        expect(client.getQueryState(marketKeys.orderBook('10', 10))?.error).toBeNull()
    })
})
