// @vitest-environment jsdom
import type { ReactNode } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { marketKeys, useAssets } from '@/features/market/hooks/queries'
import { ApiError } from '@/shared/api/error'
import type { Asset, NewAsset } from '../types'
import { useSaveAsset } from './useSaveAsset'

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

const baseAsset: Asset = {
    id: '10',
    symbol: 'BTC',
    name: 'Bitcoin',
    decimals: 8,
}

const values: NewAsset = {
    symbol: 'ETH',
    name: 'Ethereum',
    decimals: 18,
}

const updated: Asset = {
    ...baseAsset,
    name: 'Bitcoin Cash',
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

beforeEach(() => {
    mocks.request.mockReset()
    mocks.active = mocks.request as unknown as RequestFn
    mocks.user = { id: '1' }
})

afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
})

describe('useSaveAsset', () => {
    it('creates an asset with POST /assets and the full NewAsset body', async () => {
        const created: Asset = { ...values, id: '11' }
        mocks.request.mockResolvedValue(created)
        const { client, Wrapper } = setup()
        client.setQueryData(marketKeys.assets(), [baseAsset])
        const { result } = renderHook(() => useSaveAsset(), { wrapper: Wrapper })

        let saved: Asset | undefined
        await act(async () => {
            saved = await result.current.mutateAsync({ asset: null, values })
        })

        expect(saved).toEqual(created)
        expect(mocks.request).toHaveBeenCalledTimes(1)
        const [method, endpoint, options] = mocks.request.mock.calls[0] as [
            string,
            string,
            RequestOptions,
        ]
        expect(method).toBe('POST')
        expect(endpoint).toBe('/assets')
        expect(options.path).toBeUndefined()
        expect(options.body).toEqual({ symbol: 'ETH', name: 'Ethereum', decimals: 18 })
        expect(options.signal).toBeInstanceOf(AbortSignal)
        await waitFor(() => expect(result.current.isSuccess).toBe(true))
        expect(client.getQueryState(marketKeys.assets())?.isInvalidated).toBe(true)
    })

    it('updates an asset with PUT /assets/{id} using a string id and only name and decimals', async () => {
        mocks.request.mockResolvedValue(updated)
        const updateValues: NewAsset = { symbol: 'IGNORED', name: 'Bitcoin Cash', decimals: 8 }
        const { client, Wrapper } = setup()
        client.setQueryData(marketKeys.assets(), [baseAsset])
        const { result } = renderHook(() => useSaveAsset(), { wrapper: Wrapper })

        await act(async () => {
            await result.current.mutateAsync({ asset: baseAsset, values: updateValues })
        })

        const [method, endpoint, options] = mocks.request.mock.calls[0] as [
            string,
            string,
            RequestOptions,
        ]
        expect(method).toBe('PUT')
        expect(endpoint).toBe('/assets/{id}')
        expect(options.path).toEqual({ id: '10' })
        expect(typeof options.path?.id).toBe('string')
        expect(options.body).toEqual({ name: 'Bitcoin Cash', decimals: 8 })
        expect(Object.keys(options.body ?? {}).sort()).toEqual(['decimals', 'name'])
        expect(options.body).not.toHaveProperty('symbol')
        expect(client.getQueryState(marketKeys.assets())?.isInvalidated).toBe(true)
    })

    it.each([
        ['missing body', undefined],
        ['null', null],
        ['not an object', 'ok'],
        ['missing name', { id: '10', symbol: 'BTC', decimals: 8 }],
        ['non-string id', { id: 10, symbol: 'BTC', name: 'Bitcoin Cash', decimals: 8 }],
        ['non-numeric decimals', { id: '10', symbol: 'BTC', name: 'Bitcoin Cash', decimals: '8' }],
        ['foreign id', { id: '11', symbol: 'BTC', name: 'Bitcoin Cash', decimals: 8 }],
        ['foreign symbol', { id: '10', symbol: 'ETH', name: 'Bitcoin Cash', decimals: 8 }],
        ['foreign name', { id: '10', symbol: 'BTC', name: 'Bitcoin', decimals: 8 }],
        ['foreign decimals', { id: '10', symbol: 'BTC', name: 'Bitcoin Cash', decimals: 9 }],
    ])('rejects an invalid success response: %s', async (_label, response) => {
        mocks.request.mockResolvedValue(response)
        const { client, Wrapper } = setup()
        client.setQueryData(marketKeys.assets(), [baseAsset])
        const { result } = renderHook(() => useSaveAsset(), { wrapper: Wrapper })
        const updateValues: NewAsset = { symbol: 'IGNORED', name: 'Bitcoin Cash', decimals: 8 }

        await act(async () => {
            await expect(
                result.current.mutateAsync({ asset: baseAsset, values: updateValues }),
            ).rejects.toMatchObject({ code: 'INVALID_RESPONSE' })
        })

        await waitFor(() => expect(result.current.isError).toBe(true))
        expect(result.current.isSuccess).toBe(false)
        expect(result.current.data).toBeUndefined()
        expect(result.current.error).toBeInstanceOf(ApiError)
        expect(client.getQueryState(marketKeys.assets())?.isInvalidated).toBe(true)
    })

    it('rejects a created asset when the server returns foreign fields', async () => {
        mocks.request.mockResolvedValue({ ...values, id: '11', symbol: 'OTHER' })
        const { Wrapper } = setup()
        const { result } = renderHook(() => useSaveAsset(), { wrapper: Wrapper })

        await act(async () => {
            await expect(result.current.mutateAsync({ asset: null, values })).rejects.toMatchObject(
                { code: 'INVALID_RESPONSE' },
            )
        })

        expect(result.current.isSuccess).toBe(false)
        expect(result.current.data).toBeUndefined()
    })

    it('does not retry network failures and still invalidates assets', async () => {
        const failure = new ApiError(0, 'NETWORK_ERROR', 'offline')
        mocks.request.mockRejectedValue(failure)
        const { client, Wrapper } = setup(true)
        client.setQueryData(marketKeys.assets(), [baseAsset])
        const { result } = renderHook(() => useSaveAsset(), { wrapper: Wrapper })

        await act(async () => {
            await expect(result.current.mutateAsync({ asset: null, values })).rejects.toBe(failure)
        })

        expect(mocks.request).toHaveBeenCalledTimes(1)
        await waitFor(() => expect(result.current.isError).toBe(true))
        expect(result.current.error).toBe(failure)
        expect(client.getQueryState(marketKeys.assets())?.isInvalidated).toBe(true)

        act(() => result.current.reset())
        await waitFor(() => expect(result.current.error).toBeNull())
        expect(result.current.isError).toBe(false)
    })

    it('refuses to save without an active session', async () => {
        mocks.active = null
        const { client, Wrapper } = setup()
        client.setQueryData(marketKeys.assets(), [baseAsset])
        const invalidate = vi.spyOn(client, 'invalidateQueries')
        const { result } = renderHook(() => useSaveAsset(), { wrapper: Wrapper })

        await act(async () => {
            await expect(
                result.current.mutateAsync({ asset: baseAsset, values }),
            ).rejects.toMatchObject({ code: 'SESSION_CLOSED' })
        })

        expect(mocks.request).not.toHaveBeenCalled()
        expect(invalidate).not.toHaveBeenCalled()
    })

    it('cancels an in-flight assets load and replaces it with fresh data after save', async () => {
        const firstAssets = deferred<{ items: Asset[]; next_after: string | null }>()
        let assetsCalls = 0
        mocks.request.mockImplementation(async (method: string, endpoint: string) => {
            if (method === 'GET' && endpoint === '/assets') {
                assetsCalls += 1
                if (assetsCalls === 1) {
                    return firstAssets.promise
                }
                return { items: [updated], next_after: null }
            }
            if (method === 'PUT' && endpoint === '/assets/{id}') {
                return updated
            }
            throw new Error(`unexpected ${method} ${endpoint}`)
        })
        const { Wrapper } = setup()
        const { result } = renderHook(() => ({ saver: useSaveAsset(), assets: useAssets() }), {
            wrapper: Wrapper,
        })

        await waitFor(() => expect(assetsCalls).toBe(1))
        expect(result.current.assets.isFetching).toBe(true)

        const updateValues: NewAsset = { symbol: 'IGNORED', name: 'Bitcoin Cash', decimals: 8 }
        await act(async () => {
            await result.current.saver.mutateAsync({ asset: baseAsset, values: updateValues })
        })

        await waitFor(() => expect(assetsCalls).toBe(2))
        await waitFor(() =>
            expect(result.current.assets.data?.map((asset) => asset.name)).toEqual([
                'Bitcoin Cash',
            ]),
        )

        await act(async () => {
            firstAssets.resolve({ items: [baseAsset], next_after: null })
            await firstAssets.promise
        })

        expect(result.current.assets.data?.map((asset) => asset.name)).toEqual(['Bitcoin Cash'])
    })

    it('invalidates assets after an unclear network outcome', async () => {
        let assetsCalls = 0
        mocks.request.mockImplementation(async (method: string, endpoint: string) => {
            if (method === 'GET' && endpoint === '/assets') {
                assetsCalls += 1
                return {
                    items: assetsCalls === 1 ? [baseAsset] : [updated],
                    next_after: null,
                }
            }
            if (method === 'PUT' && endpoint === '/assets/{id}') {
                throw new ApiError(0, 'NETWORK_ERROR', 'offline')
            }
            throw new Error(`unexpected ${method} ${endpoint}`)
        })
        const { Wrapper } = setup()
        const { result } = renderHook(() => ({ saver: useSaveAsset(), assets: useAssets() }), {
            wrapper: Wrapper,
        })

        await waitFor(() =>
            expect(result.current.assets.data?.map((asset) => asset.name)).toEqual(['Bitcoin']),
        )
        const updateValues: NewAsset = { symbol: 'IGNORED', name: 'Bitcoin Cash', decimals: 8 }

        await act(async () => {
            await expect(
                result.current.saver.mutateAsync({ asset: baseAsset, values: updateValues }),
            ).rejects.toMatchObject({ code: 'NETWORK_ERROR' })
        })

        await waitFor(() => expect(assetsCalls).toBe(2))
        await waitFor(() =>
            expect(result.current.assets.data?.map((asset) => asset.name)).toEqual([
                'Bitcoin Cash',
            ]),
        )
    })

    it('does not touch the next session cache when an old mutation settles', async () => {
        const pendingSave = deferred<Asset>()
        const oldRequest = vi.fn<RequestFn>(() => pendingSave.promise)
        mocks.active = oldRequest
        const { client, Wrapper } = setup()
        const { result, rerender } = renderHook(() => useSaveAsset(), { wrapper: Wrapper })

        const oldValues: NewAsset = { symbol: 'IGNORED', name: 'Bitcoin Cash', decimals: 8 }
        let pending!: Promise<Asset>
        act(() => {
            pending = result.current.mutateAsync({ asset: baseAsset, values: oldValues })
        })
        await waitFor(() => expect(oldRequest).toHaveBeenCalledTimes(1))

        const newRequest = vi.fn<RequestFn>()
        mocks.active = newRequest
        mocks.user = { id: '2' }
        rerender()
        client.setQueryData(marketKeys.assets(), [updated])
        const cancel = vi.spyOn(client, 'cancelQueries')
        const invalidate = vi.spyOn(client, 'invalidateQueries')

        await act(async () => {
            pendingSave.resolve(updated)
            await pending
        })

        expect(cancel).not.toHaveBeenCalled()
        expect(invalidate).not.toHaveBeenCalled()
        expect(client.getQueryState(marketKeys.assets())?.isInvalidated).toBe(false)
        expect(client.getQueryData(marketKeys.assets())).toEqual([updated])

        const created: Asset = { ...values, id: '11' }
        newRequest.mockResolvedValue(created)
        await act(async () => {
            await result.current.mutateAsync({ asset: null, values })
        })
        expect(oldRequest).toHaveBeenCalledTimes(1)
        expect(newRequest).toHaveBeenCalledTimes(1)
        expect(newRequest.mock.calls[0]?.[0]).toBe('POST')
        await waitFor(() =>
            expect(client.getQueryState(marketKeys.assets())?.isInvalidated).toBe(true),
        )
    })
})
