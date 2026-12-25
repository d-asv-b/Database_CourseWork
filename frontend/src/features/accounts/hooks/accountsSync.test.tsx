// @vitest-environment jsdom
import type { ReactNode } from 'react'
import { QueryClient, QueryClientProvider, focusManager } from '@tanstack/react-query'
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAccounts } from './queries'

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

describe('accounts synchronization', () => {
    it('refetches balances every 5000 ms and forwards AbortSignal', async () => {
        mocks.request.mockResolvedValue([])
        const { Wrapper } = setup()

        const { result } = renderHook(() => useAccounts(), { wrapper: Wrapper })
        await settle()

        expect(result.current.data).toEqual([])
        expect(mocks.request).toHaveBeenCalledTimes(1)
        const [method, endpoint, options] = mocks.request.mock.calls[0] as [
            string,
            string,
            { signal?: AbortSignal },
        ]
        expect(method).toBe('GET')
        expect(endpoint).toBe('/accounts')
        expect(options.signal).toBeInstanceOf(AbortSignal)

        await settle(4999)
        expect(mocks.request).toHaveBeenCalledTimes(1)

        await settle(1)
        expect(mocks.request).toHaveBeenCalledTimes(2)

        await settle(5000)
        expect(mocks.request).toHaveBeenCalledTimes(3)
    })

    it('stops polling balances while unfocused and refreshes on focus', async () => {
        mocks.request.mockResolvedValue([])
        const { Wrapper } = setup()

        renderHook(() => useAccounts(), { wrapper: Wrapper })
        await settle()
        expect(mocks.request).toHaveBeenCalledTimes(1)

        act(() => focusManager.setFocused(false))
        await settle(15_000)
        expect(mocks.request).toHaveBeenCalledTimes(1)

        act(() => focusManager.setFocused(true))
        await settle()
        expect(mocks.request).toHaveBeenCalledTimes(2)

        await settle(4999)
        expect(mocks.request).toHaveBeenCalledTimes(2)
        await settle(1)
        expect(mocks.request).toHaveBeenCalledTimes(3)
    })
})
