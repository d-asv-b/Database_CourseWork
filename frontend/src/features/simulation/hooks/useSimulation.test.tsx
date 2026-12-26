// @vitest-environment jsdom
import type { ReactNode } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '@/shared/api/error'
import { useSimulation } from './useSimulation'

interface RequestOptions {
    signal?: AbortSignal
}

type RequestFn = (method: string, endpoint: string, options?: RequestOptions) => Promise<unknown>

const mocks = vi.hoisted(() => ({
    request: vi.fn<RequestFn>(),
    active: null as RequestFn | null,
    user: { id: '1' } as { id: string } | null,
}))

vi.mock('@/features/auth/session/useAuth', () => ({
    useAuth: () => ({ request: mocks.active, user: mocks.user }),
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

function deferred<T>() {
    let resolve!: (value: T) => void
    let reject!: (error: unknown) => void
    const promise = new Promise<T>((onResolve, onReject) => {
        resolve = onResolve
        reject = onReject
    })

    return { promise, resolve, reject }
}

function countCalls(fn: { mock: { calls: unknown[][] } }, method: string, endpoint?: string) {
    return fn.mock.calls.filter(
        (call) => call[0] === method && (endpoint === undefined || call[1] === endpoint),
    ).length
}

beforeEach(() => {
    vi.useFakeTimers()
    mocks.request.mockReset()
    mocks.active = mocks.request
    mocks.user = { id: '1' }
})

afterEach(() => {
    cleanup()
    vi.clearAllTimers()
    vi.useRealTimers()
})

describe('useSimulation', () => {
    it('loads state, polls every 2500 ms with a timeout signal and stops after unmount', async () => {
        mocks.request.mockResolvedValue({ state: 'STOPPED' })
        const { Wrapper } = setup()

        const { result, unmount } = renderHook(() => useSimulation(), { wrapper: Wrapper })
        expect(result.current.state).toBeUndefined()
        expect(result.current.updatedAt).toBe(0)
        expect(result.current.canCommand).toBe(false)

        await settle()

        expect(result.current.state).toBe('STOPPED')
        expect(result.current.updatedAt).toBeGreaterThan(0)
        expect(result.current.queryError).toBeNull()
        expect(result.current.pending).toBeNull()
        expect(result.current.result).toBeNull()
        expect(result.current.isFetching).toBe(false)
        expect(result.current.canCommand).toBe(true)
        expect(mocks.request).toHaveBeenCalledTimes(1)

        const [method, endpoint, options] = mocks.request.mock.calls[0] as [
            string,
            string,
            RequestOptions,
        ]
        expect(method).toBe('GET')
        expect(endpoint).toBe('/simulation/state')
        expect(options.signal).toBeInstanceOf(AbortSignal)
        expect(options.signal?.aborted).toBe(false)

        await settle(2499)
        expect(mocks.request).toHaveBeenCalledTimes(1)

        await settle(1)
        expect(mocks.request).toHaveBeenCalledTimes(2)

        await settle(2500)
        expect(mocks.request).toHaveBeenCalledTimes(3)

        const updatedAt = result.current.updatedAt
        unmount()
        await settle(10_000)
        expect(mocks.request).toHaveBeenCalledTimes(3)
        expect(result.current.updatedAt).toBe(updatedAt)
    })

    it('cancels a stale GET, does not poll during POST and applies the expected response at once', async () => {
        const post = deferred<unknown>()
        const staleGet = deferred<unknown>()
        let getCalls = 0
        mocks.request.mockImplementation(async (method, endpoint) => {
            if (method === 'GET' && endpoint === '/simulation/state') {
                getCalls += 1
                if (getCalls === 1) {
                    return { state: 'STOPPED' }
                }
                if (getCalls === 2) {
                    return staleGet.promise
                }
                return { state: 'RUNNING' }
            }
            if (method === 'POST' && endpoint === '/simulation/start') {
                return post.promise
            }
            throw new Error(`unexpected ${method} ${endpoint}`)
        })
        const { Wrapper } = setup()

        const { result } = renderHook(() => useSimulation(), { wrapper: Wrapper })
        await settle()
        expect(result.current.state).toBe('STOPPED')

        await settle(2500)
        expect(getCalls).toBe(2)
        const staleOptions = mocks.request.mock.calls[1]?.[2] as RequestOptions
        expect(staleOptions.signal?.aborted).toBe(false)
        const updatedBefore = result.current.updatedAt

        let command!: Promise<void>
        act(() => {
            command = result.current.run('start')
        })
        await settle()

        expect(staleOptions.signal?.aborted).toBe(true)
        expect(result.current.pending).toBe('start')
        expect(result.current.canCommand).toBe(false)
        expect(countCalls(mocks.request, 'POST', '/simulation/start')).toBe(1)
        const postOptions = mocks.request.mock.calls[2]?.[2] as RequestOptions
        expect(postOptions.signal).toBeInstanceOf(AbortSignal)

        await settle(10_000)
        expect(getCalls).toBe(2)

        await act(async () => {
            post.resolve({ state: 'RUNNING' })
            await command
        })
        await settle()

        expect(result.current.state).toBe('RUNNING')
        expect(result.current.pending).toBeNull()
        expect(result.current.result).toEqual({ command: 'start', error: null })
        expect(result.current.canCommand).toBe(true)
        expect(result.current.updatedAt).toBeGreaterThanOrEqual(updatedBefore)
        expect(getCalls).toBe(2)

        await act(async () => {
            staleGet.resolve({ state: 'STOPPED' })
            await Promise.resolve()
        })
        await settle()
        expect(result.current.state).toBe('RUNNING')

        await settle(2500)
        expect(getCalls).toBe(3)
    })

    it('blocks a synchronous double call', async () => {
        const post = deferred<unknown>()
        mocks.request.mockImplementation(async (method, endpoint) => {
            if (method === 'GET') {
                return { state: 'STOPPED' }
            }
            if (method === 'POST' && endpoint === '/simulation/start') {
                return post.promise
            }
            throw new Error(`unexpected ${method} ${endpoint}`)
        })
        const { Wrapper } = setup()

        const { result } = renderHook(() => useSimulation(), { wrapper: Wrapper })
        await settle()

        let first!: Promise<void>
        let second!: Promise<void>
        act(() => {
            first = result.current.run('start')
            second = result.current.run('start')
        })

        expect(countCalls(mocks.request, 'POST', '/simulation/start')).toBe(1)
        expect(result.current.pending).toBe('start')

        await act(async () => {
            post.resolve({ state: 'RUNNING' })
            await Promise.all([first, second])
        })
        await settle()

        expect(result.current.state).toBe('RUNNING')
        expect(result.current.pending).toBeNull()
    })

    it('rejects commands before the first state and when canRun does not allow them', async () => {
        const firstGet = deferred<unknown>()
        mocks.request.mockImplementation(async (method, endpoint) => {
            if (method === 'GET') {
                return firstGet.promise
            }
            if (method === 'POST' && endpoint === '/simulation/start') {
                return { state: 'RUNNING' }
            }
            throw new Error(`unexpected ${method} ${endpoint}`)
        })
        const { Wrapper } = setup()

        const { result } = renderHook(() => useSimulation(), { wrapper: Wrapper })
        await settle()

        expect(result.current.canCommand).toBe(false)
        await act(async () => {
            await expect(result.current.run('start')).resolves.toBeUndefined()
        })
        expect(countCalls(mocks.request, 'POST')).toBe(0)

        await act(async () => {
            firstGet.resolve({ state: 'RUNNING' })
            await Promise.resolve()
        })
        await settle()
        expect(result.current.state).toBe('RUNNING')
        expect(result.current.canCommand).toBe(true)

        await act(async () => {
            await expect(result.current.run('start')).resolves.toBeUndefined()
        })
        expect(countCalls(mocks.request, 'POST')).toBe(0)
        expect(result.current.result).toBeNull()
    })

    it('keeps commands unavailable after a GET error and recovers after a successful poll', async () => {
        const failure = new ApiError(500, 'INTERNAL_ERROR', 'failure')
        let getCalls = 0
        mocks.request.mockImplementation(async (method) => {
            if (method !== 'GET') {
                throw new Error(`unexpected ${method}`)
            }
            getCalls += 1
            if (getCalls === 1) {
                throw failure
            }
            return { state: 'STOPPED' }
        })
        const { Wrapper } = setup()

        const { result } = renderHook(() => useSimulation(), { wrapper: Wrapper })
        await settle()

        expect(result.current.state).toBeUndefined()
        expect(result.current.queryError).toBe(failure)
        expect(result.current.canCommand).toBe(false)

        await act(async () => {
            await result.current.run('start')
        })
        expect(countCalls(mocks.request, 'POST')).toBe(0)

        await settle(2500)
        expect(result.current.state).toBe('STOPPED')
        expect(result.current.queryError).toBeNull()
        expect(result.current.canCommand).toBe(true)
    })

    it('validates a GET response and exposes the parse error', async () => {
        mocks.request.mockResolvedValue({ state: 'BROKEN' })
        const { Wrapper } = setup()

        const { result } = renderHook(() => useSimulation(), { wrapper: Wrapper })
        await settle()

        expect(result.current.state).toBeUndefined()
        expect(result.current.queryError).toBeInstanceOf(ApiError)
        expect(result.current.canCommand).toBe(false)
    })

    it('shows a command error immediately and blocks commands until GET reconciles', async () => {
        const failure = new ApiError(503, 'SIMULATION_UNAVAILABLE', 'unavailable')
        const reconcile = deferred<unknown>()
        let getCalls = 0
        let postCalls = 0
        mocks.request.mockImplementation(async (method, endpoint) => {
            if (method === 'GET' && endpoint === '/simulation/state') {
                getCalls += 1
                if (getCalls === 1) {
                    return { state: 'STOPPED' }
                }
                if (getCalls === 2) {
                    return reconcile.promise
                }
                return { state: 'RUNNING' }
            }
            if (method === 'POST' && endpoint === '/simulation/start') {
                postCalls += 1
                throw failure
            }
            throw new Error(`unexpected ${method} ${endpoint}`)
        })
        const { Wrapper } = setup()

        const { result } = renderHook(() => useSimulation(), { wrapper: Wrapper })
        await settle()

        await act(async () => {
            await expect(result.current.run('start')).resolves.toBeUndefined()
        })
        await settle()

        expect(result.current.result).toEqual({ command: 'start', error: failure })
        expect(result.current.pending).toBeNull()
        expect(result.current.state).toBe('STOPPED')
        expect(result.current.canCommand).toBe(false)
        expect(getCalls).toBe(2)
        expect(postCalls).toBe(1)

        await act(async () => {
            await result.current.run('stop')
        })
        expect(postCalls).toBe(1)

        await act(async () => {
            reconcile.resolve({ state: 'RUNNING' })
            await Promise.resolve()
        })
        await settle()

        expect(result.current.state).toBe('RUNNING')
        expect(result.current.canCommand).toBe(true)
        expect(postCalls).toBe(1)
        expect(result.current.result).toEqual({ command: 'start', error: failure })
    })

    it('exposes reconciling until a clarifying GET succeeds, even when that GET fails', async () => {
        const timeout = new ApiError(0, 'TIMEOUT', 'timeout')
        const reconcileFailure = new ApiError(500, 'INTERNAL_ERROR', 'failure')
        const reconcile = deferred<unknown>()
        let getCalls = 0
        mocks.request.mockImplementation(async (method, endpoint) => {
            if (method === 'GET' && endpoint === '/simulation/state') {
                getCalls += 1
                if (getCalls === 1) {
                    return { state: 'RUNNING' }
                }
                if (getCalls === 2) {
                    return reconcile.promise
                }
                return { state: 'PAUSED' }
            }
            if (method === 'POST' && endpoint === '/simulation/pause') {
                throw timeout
            }
            throw new Error(`unexpected ${method} ${endpoint}`)
        })
        const { Wrapper } = setup()

        const { result } = renderHook(() => useSimulation(), { wrapper: Wrapper })
        await settle()
        expect(result.current.reconciling).toBe(false)
        expect(result.current.state).toBe('RUNNING')

        await act(async () => {
            await result.current.run('pause')
        })
        await settle()

        expect(result.current.reconciling).toBe(true)
        expect(result.current.state).toBe('RUNNING')
        expect(result.current.queryError).toBeNull()
        expect(result.current.canCommand).toBe(false)
        expect(getCalls).toBe(2)

        await act(async () => {
            reconcile.reject(reconcileFailure)
            await Promise.resolve()
        })
        await settle()

        expect(result.current.reconciling).toBe(true)
        expect(result.current.state).toBe('RUNNING')
        expect(result.current.queryError).toBe(reconcileFailure)
        expect(result.current.canCommand).toBe(false)

        await settle(2500)

        expect(getCalls).toBe(3)
        expect(result.current.reconciling).toBe(false)
        expect(result.current.state).toBe('PAUSED')
        expect(result.current.queryError).toBeNull()
        expect(result.current.canCommand).toBe(true)
    })

    it('does not retry a timed-out POST and waits for a successful GET reconciliation', async () => {
        const timeout = new ApiError(0, 'TIMEOUT', 'timeout')
        const reconcile = deferred<unknown>()
        let getCalls = 0
        let postCalls = 0
        mocks.request.mockImplementation(async (method, endpoint) => {
            if (method === 'GET' && endpoint === '/simulation/state') {
                getCalls += 1
                if (getCalls === 1) {
                    return { state: 'STOPPED' }
                }
                if (getCalls === 2) {
                    return reconcile.promise
                }
                return { state: 'STOPPED' }
            }
            if (method === 'POST' && endpoint === '/simulation/start') {
                postCalls += 1
                throw timeout
            }
            throw new Error(`unexpected ${method} ${endpoint}`)
        })
        const { Wrapper } = setup()

        const { result } = renderHook(() => useSimulation(), { wrapper: Wrapper })
        await settle()

        await act(async () => {
            await result.current.run('start')
        })
        await settle()

        expect(result.current.result).toEqual({ command: 'start', error: timeout })
        expect(result.current.canCommand).toBe(false)
        expect(postCalls).toBe(1)

        await settle(10_000)
        expect(postCalls).toBe(1)

        await act(async () => {
            await result.current.run('start')
            await result.current.run('stop')
        })
        expect(postCalls).toBe(1)

        await act(async () => {
            reconcile.resolve({ state: 'STOPPED' })
            await Promise.resolve()
        })
        await settle()

        expect(result.current.state).toBe('STOPPED')
        expect(result.current.canCommand).toBe(true)
        expect(result.current.result).toEqual({ command: 'start', error: timeout })
        expect(postCalls).toBe(1)
    })

    it('stays blocked when the clarifying GET fails and recovers on a later poll', async () => {
        const failure = new ApiError(503, 'SIMULATION_UNAVAILABLE', 'unavailable')
        const reconcileFailure = new ApiError(500, 'INTERNAL_ERROR', 'failure')
        let getCalls = 0
        mocks.request.mockImplementation(async (method, endpoint) => {
            if (method === 'GET' && endpoint === '/simulation/state') {
                getCalls += 1
                if (getCalls === 1) {
                    return { state: 'STOPPED' }
                }
                if (getCalls === 2) {
                    throw reconcileFailure
                }
                return { state: 'RUNNING' }
            }
            if (method === 'POST' && endpoint === '/simulation/start') {
                throw failure
            }
            throw new Error(`unexpected ${method} ${endpoint}`)
        })
        const { Wrapper } = setup()

        const { result } = renderHook(() => useSimulation(), { wrapper: Wrapper })
        await settle()

        await act(async () => {
            await result.current.run('start')
        })
        await settle()

        expect(getCalls).toBe(2)
        expect(result.current.queryError).toBe(reconcileFailure)
        expect(result.current.canCommand).toBe(false)

        await act(async () => {
            await result.current.run('start')
        })
        expect(countCalls(mocks.request, 'POST', '/simulation/start')).toBe(1)

        await settle(2500)
        expect(getCalls).toBe(3)
        expect(result.current.state).toBe('RUNNING')
        expect(result.current.queryError).toBeNull()
        expect(result.current.canCommand).toBe(true)
    })

    it('clarifies with GET when the POST response does not match the expected state', async () => {
        let getCalls = 0
        mocks.request.mockImplementation(async (method, endpoint) => {
            if (method === 'GET' && endpoint === '/simulation/state') {
                getCalls += 1
                if (getCalls === 1) {
                    return { state: 'STOPPED' }
                }
                return { state: 'RUNNING' }
            }
            if (method === 'POST' && endpoint === '/simulation/start') {
                return { state: 'PAUSED' }
            }
            throw new Error(`unexpected ${method} ${endpoint}`)
        })
        const { Wrapper } = setup()

        const { result } = renderHook(() => useSimulation(), { wrapper: Wrapper })
        await settle()

        await act(async () => {
            await result.current.run('start')
        })
        await settle()

        expect(result.current.result?.command).toBe('start')
        expect(result.current.result?.error).toBeInstanceOf(ApiError)
        expect(getCalls).toBe(2)
        expect(result.current.state).toBe('RUNNING')
        expect(result.current.canCommand).toBe(true)
    })

    it('stops polling after a 403 GET response', async () => {
        const forbidden = new ApiError(403, 'FORBIDDEN', 'forbidden')
        mocks.request.mockRejectedValue(forbidden)
        const { Wrapper } = setup()

        const { result } = renderHook(() => useSimulation(), { wrapper: Wrapper })
        await settle()

        expect(result.current.queryError).toBe(forbidden)
        expect(result.current.canCommand).toBe(false)
        expect(mocks.request).toHaveBeenCalledTimes(1)

        await settle(10_000)
        expect(mocks.request).toHaveBeenCalledTimes(1)

        act(() => {
            result.current.refresh()
        })
        await settle()
        expect(mocks.request).toHaveBeenCalledTimes(2)

        await settle(10_000)
        expect(mocks.request).toHaveBeenCalledTimes(2)
    })

    it('stops polling when a command is rejected with 403', async () => {
        const forbidden = new ApiError(403, 'FORBIDDEN', 'forbidden')
        let getCalls = 0
        mocks.request.mockImplementation(async (method, endpoint) => {
            if (method === 'GET' && endpoint === '/simulation/state') {
                getCalls += 1
                if (getCalls === 1) {
                    return { state: 'STOPPED' }
                }
                throw forbidden
            }
            if (method === 'POST' && endpoint === '/simulation/start') {
                throw forbidden
            }
            throw new Error(`unexpected ${method} ${endpoint}`)
        })
        const { Wrapper } = setup()

        const { result } = renderHook(() => useSimulation(), { wrapper: Wrapper })
        await settle()

        await act(async () => {
            await result.current.run('start')
        })
        await settle()

        expect(result.current.result).toEqual({ command: 'start', error: forbidden })
        expect(result.current.queryError).toBe(forbidden)
        expect(result.current.canCommand).toBe(false)
        expect(getCalls).toBe(2)

        await settle(10_000)
        expect(getCalls).toBe(2)
    })

    it('ignores a late POST result of the previous session after the session changes', async () => {
        const oldPost = deferred<unknown>()
        const oldRequest = vi.fn<RequestFn>(async (method) => {
            if (method === 'GET') {
                return { state: 'STOPPED' }
            }
            return oldPost.promise
        })
        const newRequest = vi.fn<RequestFn>(async (method) => {
            if (method === 'GET') {
                return { state: 'PAUSED' }
            }
            return { state: 'RUNNING' }
        })
        mocks.active = oldRequest
        const { Wrapper } = setup()

        const { result, rerender } = renderHook(() => useSimulation(), { wrapper: Wrapper })
        await settle()
        expect(result.current.state).toBe('STOPPED')

        let command!: Promise<void>
        act(() => {
            command = result.current.run('start')
        })
        await settle()
        expect(result.current.pending).toBe('start')
        expect(countCalls(oldRequest, 'POST', '/simulation/start')).toBe(1)

        act(() => {
            mocks.active = newRequest
            mocks.user = { id: '2' }
            rerender()
        })
        await settle()

        expect(result.current.pending).toBeNull()
        expect(result.current.result).toBeNull()
        expect(result.current.state).toBe('PAUSED')
        expect(countCalls(newRequest, 'GET', '/simulation/state')).toBeGreaterThanOrEqual(1)

        await act(async () => {
            oldPost.resolve({ state: 'RUNNING' })
            await command
        })
        await settle()

        expect(result.current.state).toBe('PAUSED')
        expect(result.current.result).toBeNull()
        expect(result.current.pending).toBeNull()

        await act(async () => {
            await result.current.run('resume')
        })
        expect(countCalls(newRequest, 'POST', '/simulation/resume')).toBe(1)
        expect(result.current.state).toBe('RUNNING')
    })

    it('ignores a late GET from the previous session', async () => {
        const oldGet = deferred<unknown>()
        const oldRequest = vi.fn<RequestFn>(() => oldGet.promise)
        const newRequest = vi.fn<RequestFn>(async () => ({ state: 'PAUSED' }))
        mocks.active = oldRequest
        const { Wrapper } = setup()

        const { result, rerender } = renderHook(() => useSimulation(), { wrapper: Wrapper })
        await settle()
        expect(countCalls(oldRequest, 'GET', '/simulation/state')).toBe(1)

        act(() => {
            mocks.active = newRequest
            mocks.user = { id: '2' }
            rerender()
        })
        await settle()

        expect(result.current.state).toBe('PAUSED')

        await act(async () => {
            oldGet.resolve({ state: 'RUNNING' })
            await Promise.resolve()
        })
        await settle()

        expect(result.current.state).toBe('PAUSED')
        expect(result.current.queryError).toBeNull()
    })
})
