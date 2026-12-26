// @vitest-environment jsdom
import type { ReactNode } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '@/shared/api/error'
import type { Transfer } from '../types'
import { transferKeys, useTransferHistory } from './queries'

type RequestFn = (method: string, endpoint: string, options?: unknown) => Promise<unknown>

const mocks = vi.hoisted(() => ({
    request: vi.fn<RequestFn>(),
    user: { id: '1' } as { id: string } | null,
    active: true,
}))

vi.mock('@/features/auth/session/useAuth', () => ({
    useAuth: () => ({ request: mocks.active ? mocks.request : null, user: mocks.user }),
}))

function makeTransfer(overrides: Partial<Transfer> = {}): Transfer {
    return {
        id: '1',
        account_id: '3',
        asset_id: '2',
        amount: '10.5',
        direction: 'DEPOSIT',
        request_key: 'key',
        status: 'COMPLETED',
        created_at: '2026-01-02T03:04:05Z',
        completed_at: '2026-01-02T03:04:06Z',
        ...overrides,
    }
}

function optionsOf(call: unknown[]) {
    return call[2] as { query?: Record<string, unknown>; signal?: AbortSignal } | undefined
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
    mocks.user = { id: '1' }
    mocks.active = true
})

afterEach(() => {
    cleanup()
})

describe('useTransferHistory', () => {
    it('loads pages with an owner key, exact cursors and deduplicated items', async () => {
        const big = '9223372036854775807'
        const cursor = '9007199254740993'
        const first = makeTransfer({ id: big })
        const second = makeTransfer({ id: cursor })
        const third = makeTransfer({ id: '7' })

        mocks.request.mockImplementation(async (_method, _endpoint, options) => {
            const before = (options as { query?: { before?: string } } | undefined)?.query?.before
            if (before === undefined) {
                return { items: [first, second], next_before: cursor }
            }
            if (before === cursor) {
                return { items: [second, third], next_before: null }
            }
            throw new Error(`unexpected before: ${before}`)
        })
        const { client, Wrapper } = setup()

        const { result } = renderHook(() => useTransferHistory(), { wrapper: Wrapper })
        await waitFor(() => expect(result.current.items).toHaveLength(2))

        expect(transferKeys.all).toEqual(['transfers'])
        expect(mocks.request).toHaveBeenNthCalledWith(1, 'GET', '/transfers', expect.anything())
        const firstCall = mocks.request.mock.calls[0] as unknown[]
        expect(firstCall[0]).toBe('GET')
        expect(firstCall[1]).toBe('/transfers')
        expect(optionsOf(firstCall)?.signal).toBeInstanceOf(AbortSignal)
        expect(optionsOf(firstCall)?.query?.before).toBeUndefined()

        const keys = client
            .getQueryCache()
            .getAll()
            .map((query) => query.queryKey)
        expect(keys.some((key) => key[0] === 'transfers' && key.includes('1'))).toBe(true)

        expect(result.current.items.map((item) => item.id)).toEqual([big, cursor])
        expect(result.current.items[0]?.id).toBe(big)
        expect(result.current.hasNextPage).toBe(true)
        expect(result.current.isSuccess).toBe(true)
        expect(typeof result.current.refetch).toBe('function')
        expect(typeof result.current.fetchNextPage).toBe('function')

        await act(async () => {
            await result.current.fetchNextPage()
        })

        const secondCall = mocks.request.mock.calls[1] as unknown[]
        expect(optionsOf(secondCall)?.query?.before).toBe(cursor)
        expect(optionsOf(secondCall)?.signal).toBeInstanceOf(AbortSignal)
        await waitFor(() =>
            expect(result.current.items.map((item) => item.id)).toEqual([big, cursor, '7']),
        )
        expect(result.current.hasNextPage).toBe(false)
    })

    it('stops when the server repeats the same cursor', async () => {
        const cursor = '9007199254740992'
        const first = makeTransfer({ id: '5' })
        const second = makeTransfer({ id: '4' })

        mocks.request.mockImplementation(async (_method, _endpoint, options) => {
            const before = (options as { query?: { before?: string } } | undefined)?.query?.before
            if (before === undefined) {
                return { items: [first], next_before: cursor }
            }
            return { items: [second], next_before: cursor }
        })
        const { Wrapper } = setup()

        const { result } = renderHook(() => useTransferHistory(), { wrapper: Wrapper })
        await waitFor(() => expect(result.current.items).toHaveLength(1))

        await act(async () => {
            await result.current.fetchNextPage()
        })

        await waitFor(() => expect(result.current.items.map((item) => item.id)).toEqual(['5', '4']))
        expect(result.current.hasNextPage).toBe(false)
        expect(mocks.request).toHaveBeenCalledTimes(2)

        await act(async () => {
            await result.current.fetchNextPage()
        })
        expect(mocks.request).toHaveBeenCalledTimes(2)
    })

    it('refetches fresh history after invalidation through transferKeys.all', async () => {
        let version = 0
        const old = makeTransfer({ id: '1' })
        const fresh = makeTransfer({ id: '2' })
        const latest = makeTransfer({ id: '3' })

        mocks.request.mockImplementation(async () => {
            if (version === 0) {
                return { items: [old], next_before: null }
            }
            if (version === 1) {
                return { items: [fresh], next_before: null }
            }
            return { items: [latest], next_before: null }
        })
        const { client, Wrapper } = setup()

        const { result } = renderHook(() => useTransferHistory(), { wrapper: Wrapper })
        await waitFor(() => expect(result.current.items.map((item) => item.id)).toEqual(['1']))

        version = 1
        await act(async () => {
            await client.invalidateQueries({ queryKey: transferKeys.all })
        })
        await waitFor(() => expect(result.current.items.map((item) => item.id)).toEqual(['2']))
        expect(mocks.request).toHaveBeenCalledTimes(2)

        version = 2
        await act(async () => {
            await result.current.refetch()
        })
        await waitFor(() => expect(result.current.items.map((item) => item.id)).toEqual(['3']))
        expect(mocks.request).toHaveBeenCalledTimes(3)
    })

    it('keeps cached history isolated by owner', async () => {
        const firstOwnerItem = makeTransfer({ id: '11' })
        const secondOwnerItem = makeTransfer({ id: '22' })
        const pending = deferred<{ items: Transfer[]; next_before: string | null }>()

        mocks.request.mockResolvedValueOnce({ items: [firstOwnerItem], next_before: null })
        const { client, Wrapper } = setup()

        const { result, rerender } = renderHook(() => useTransferHistory(), {
            wrapper: Wrapper,
        })
        await waitFor(() => expect(result.current.items.map((item) => item.id)).toEqual(['11']))

        mocks.request.mockReturnValueOnce(pending.promise)
        mocks.user = { id: '2' }
        rerender()

        expect(result.current.items).toEqual([])

        await act(async () => {
            pending.resolve({ items: [secondOwnerItem], next_before: null })
            await pending.promise
        })
        await waitFor(() => expect(result.current.items.map((item) => item.id)).toEqual(['22']))

        const keys = client
            .getQueryCache()
            .getAll()
            .map((query) => query.queryKey)
        expect(keys.some((key) => key[0] === 'transfers' && key.includes('1'))).toBe(true)
        expect(keys.some((key) => key[0] === 'transfers' && key.includes('2'))).toBe(true)
    })

    it('exposes errors with empty items and recovers on refetch', async () => {
        const recovered = makeTransfer({ id: '8' })
        mocks.request.mockRejectedValueOnce(new ApiError(503, 'DB_UNAVAILABLE', 'unavailable'))
        const { Wrapper } = setup()

        const { result } = renderHook(() => useTransferHistory(), { wrapper: Wrapper })
        await waitFor(() => expect(result.current.isError).toBe(true))

        expect(result.current.items).toEqual([])
        expect(result.current.error).toBeInstanceOf(ApiError)
        expect(typeof result.current.refetch).toBe('function')

        mocks.request.mockResolvedValueOnce({ items: [recovered], next_before: null })
        await act(async () => {
            await result.current.refetch()
        })
        await waitFor(() => expect(result.current.items.map((item) => item.id)).toEqual(['8']))
        expect(result.current.isError).toBe(false)
    })

    it('returns empty items and makes no request without a session', () => {
        mocks.active = false
        mocks.user = null
        const { Wrapper } = setup()

        const { result } = renderHook(() => useTransferHistory(), { wrapper: Wrapper })

        expect(result.current.items).toEqual([])
        expect(mocks.request).not.toHaveBeenCalled()
        expect(typeof result.current.fetchNextPage).toBe('function')
    })

    it('does not fetch without an owner even when a request is available', async () => {
        mocks.active = true
        mocks.user = null
        mocks.request.mockResolvedValue({ items: [makeTransfer({ id: '1' })], next_before: null })
        const { Wrapper } = setup()

        const { result, rerender } = renderHook(() => useTransferHistory(), {
            wrapper: Wrapper,
        })

        expect(result.current.items).toEqual([])
        expect(mocks.request).not.toHaveBeenCalled()

        mocks.user = { id: '1' }
        rerender()
        await waitFor(() => expect(result.current.items.map((item) => item.id)).toEqual(['1']))
        expect(mocks.request).toHaveBeenCalledTimes(1)
    })

    it('discards an old page that resolves after invalidation', async () => {
        const initial = makeTransfer({ id: '5' })
        const fresh = makeTransfer({ id: '9' })
        const stale = makeTransfer({ id: '1' })
        const oldPage = deferred<{ items: Transfer[]; next_before: string | null }>()
        let initialRequests = 0

        mocks.request.mockImplementation((_method, _endpoint, options) => {
            const before = (options as { query?: { before?: string } } | undefined)?.query?.before
            if (before !== undefined) {
                return oldPage.promise
            }
            initialRequests += 1
            if (initialRequests === 1) {
                return Promise.resolve({ items: [initial], next_before: '5' })
            }
            return Promise.resolve({ items: [fresh], next_before: null })
        })
        const { client, Wrapper } = setup()

        const { result } = renderHook(() => useTransferHistory(), { wrapper: Wrapper })
        await waitFor(() => expect(result.current.items.map((item) => item.id)).toEqual(['5']))

        let nextPromise: Promise<unknown>
        act(() => {
            nextPromise = result.current.fetchNextPage().catch(() => undefined)
        })
        await waitFor(() => expect(mocks.request).toHaveBeenCalledTimes(2))

        await act(async () => {
            await client.invalidateQueries({ queryKey: transferKeys.all })
        })
        await waitFor(() => expect(result.current.items.map((item) => item.id)).toEqual(['9']))

        await act(async () => {
            oldPage.resolve({ items: [stale], next_before: null })
            await nextPromise
        })

        expect(result.current.items.map((item) => item.id)).toEqual(['9'])
        const cached = client
            .getQueryCache()
            .getAll()
            .flatMap((query) => {
                const data = query.state.data as { pages?: { items: Transfer[] }[] } | undefined
                return data?.pages?.flatMap((page) => page.items.map((item) => item.id)) ?? []
            })
        expect(cached).not.toContain('1')
    })
})
