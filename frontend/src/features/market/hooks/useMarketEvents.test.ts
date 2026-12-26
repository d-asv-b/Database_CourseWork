// @vitest-environment jsdom

import { act, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useMarketEvents } from './useMarketEvents'

const { invalidateQueries, getAccessToken } = vi.hoisted(() => ({
    invalidateQueries: vi.fn(async () => undefined),
    getAccessToken: () => 'test-access-token',
}))

vi.mock('@tanstack/react-query', async (importOriginal) => ({
    ...(await importOriginal<typeof import('@tanstack/react-query')>()),
    useQueryClient: () => cache,
}))
vi.mock('@/features/auth/session/useAuth', () => ({
    useAuth: () => ({ getAccessToken }),
}))

const cache = { invalidateQueries }

class TestSocket {
    static readonly OPEN = 1
    static instances: TestSocket[] = []
    readyState = TestSocket.OPEN
    onopen?: () => void
    onclose?: () => void
    onmessage?: (message: { data: string }) => void
    send = vi.fn()
    close = vi.fn()

    constructor() {
        TestSocket.instances.push(this)
    }
}

afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
    vi.unstubAllEnvs()
    vi.clearAllMocks()
    TestSocket.instances = []
})

describe('market events', () => {
    it('refreshes REST queries on reconnect and acknowledges after refresh', async () => {
        vi.useFakeTimers()
        vi.stubGlobal('WebSocket', TestSocket)
        const { unmount } = renderHook(() => useMarketEvents('42'))
        const [first] = TestSocket.instances
        if (!first) {
            throw new Error('Expected an initial WebSocket connection')
        }
        first.onopen?.()
        expect(first.send).toHaveBeenCalledWith('42 test-access-token')

        await act(async () => first.onmessage?.({ data: 'ready ack1' }))
        expect(invalidateQueries).toHaveBeenCalledWith({ queryKey: ['market', 'orderBook', '42'] })
        expect(invalidateQueries).toHaveBeenCalledWith({ queryKey: ['orders'] })
        expect(first.send).toHaveBeenLastCalledWith('ack1')

        invalidateQueries.mockClear()
        first.onclose?.()
        await act(async () => vi.advanceTimersByTimeAsync(1000))
        const [, second] = TestSocket.instances
        if (!second) {
            throw new Error('Expected a WebSocket reconnect')
        }
        second.onopen?.()
        await act(async () => second.onmessage?.({ data: 'ready ack2' }))
        expect(invalidateQueries).toHaveBeenCalledWith({ queryKey: ['accounts'] })
        expect(second.send).toHaveBeenLastCalledWith('ack2')
        unmount()
        expect(second.close).toHaveBeenCalledOnce()
    })

    it('can leave market updates to REST polling', () => {
        vi.stubGlobal('WebSocket', TestSocket)
        vi.stubEnv('VITE_WS_ENABLED', 'false')
        renderHook(() => useMarketEvents('42'))

        expect(TestSocket.instances).toHaveLength(0)
    })
})
