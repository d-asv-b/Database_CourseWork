// @vitest-environment jsdom
import { StrictMode, type ReactNode } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AuthProvider } from './AuthProvider'
import { useAuth } from './useAuth'

const profile = {
    id: '42',
    name: 'Тест',
    email: 'test@example.org',
    roles: ['TRADER'],
    permissions: 0,
}
const credentials = { email: profile.email, password: 'test-only-fixture' }
const tokens = () =>
    Response.json({ access_token: 'fixture', token_type: 'Bearer', expires_in: 60 })
const denied = () => new Response(null, { status: 401 })
const unavailable = () => new Response(null, { status: 503 })
const success = () => new Response(null, { status: 204 })

function setup(first: Response, second?: Response) {
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValueOnce(first)
    if (second) {
        fetch.mockResolvedValueOnce(second)
    }

    vi.stubGlobal('fetch', fetch)
    const cache = new QueryClient()
    function Wrapper({ children }: { children: ReactNode }) {
        return (
            <StrictMode>
                <QueryClientProvider client={cache}>
                    <AuthProvider>{children}</AuthProvider>
                </QueryClientProvider>
            </StrictMode>
        )
    }

    const { result } = renderHook(() => useAuth(), { wrapper: Wrapper })
    const status = (value: string) => waitFor(() => expect(result.current.status).toBe(value))
    const paths = () =>
        fetch.mock.calls.map(
            ([url]) =>
                new URL(String(url), 'http://localhost').pathname.match(
                    /\/(auth|orders|transfers)\b.*/,
                )?.[0],
        )

    return { fetch, cache, result, status, paths }
}

afterEach(() => {
    cleanup()
    vi.unstubAllGlobals()
    localStorage.clear()
    sessionStorage.clear()
})

describe('AuthProvider', () => {
    it('restores once in StrictMode and keeps credentials out of storage', async () => {
        const { result, paths, status, fetch } = setup(tokens(), Response.json(profile))

        await status('authenticated')

        expect(result.current.user).toEqual(profile)
        expect(paths()).toEqual(['/auth/refresh', '/auth/me'])
        expect(new Headers(fetch.mock.calls[1]?.[1]?.headers).get('Authorization')).toBe(
            'Bearer fixture',
        )
        expect(localStorage.length).toBe(0)
        expect(sessionStorage.length).toBe(0)
    })

    it('treats a missing cookie as a guest without requesting a profile', async () => {
        const { result, paths, status } = setup(denied())

        await status('anonymous')

        expect(result.current.user).toBeNull()
        expect(paths()).toEqual(['/auth/refresh'])
    })

    it('does not rotate twice when a fresh token is rejected by me', async () => {
        const { paths, status } = setup(tokens(), denied())

        await status('anonymous')

        expect(paths()).toEqual(['/auth/refresh', '/auth/me'])
    })

    it('retries a failed restoration only on demand', async () => {
        const { fetch, result, status, paths } = setup(unavailable())
        await status('error')
        expect(paths()).toEqual(['/auth/refresh'])

        fetch.mockResolvedValueOnce(tokens()).mockResolvedValueOnce(Response.json(profile))
        await act(() => result.current.retry())

        expect(result.current.status).toBe('authenticated')
    })

    it('returns login errors to the form and permits another login', async () => {
        const { fetch, result, status } = setup(denied())
        await status('anonymous')
        fetch
            .mockResolvedValueOnce(denied())
            .mockResolvedValueOnce(tokens())
            .mockResolvedValueOnce(Response.json(profile))

        await act(async () => {
            await expect(result.current.login(credentials)).rejects.toMatchObject({ status: 401 })
        })
        expect(result.current.status).toBe('anonymous')

        await act(() => result.current.login(credentials))
        expect(result.current.user).toEqual(profile)
    })

    it('clears cached user data on expiration', async () => {
        const { fetch, result, status, cache } = setup(tokens(), Response.json(profile))
        await status('authenticated')
        cache.setQueryData(['private'], profile)
        fetch.mockResolvedValueOnce(denied()).mockResolvedValueOnce(denied())

        await act(async () => {
            await expect(result.current.request?.('GET', '/orders')).rejects.toMatchObject({
                status: 401,
            })
        })

        expect(result.current.status).toBe('anonymous')
        expect(cache.getQueryData(['private'])).toBeUndefined()
    })

    it('retries failed logout without restoring the old session', async () => {
        const { fetch, result, status, cache, paths } = setup(tokens(), Response.json(profile))
        await status('authenticated')
        cache.setQueryData(['private'], profile)
        fetch.mockResolvedValueOnce(unavailable()).mockResolvedValueOnce(success())

        await act(() => result.current.logout())
        expect(result.current.status).toBe('error')
        expect(result.current.user).toBeNull()
        expect(cache.getQueryData(['private'])).toBeUndefined()

        await act(() => result.current.retry())
        expect(result.current.status).toBe('anonymous')
        expect(paths().slice(-2)).toEqual(['/auth/logout', '/auth/logout'])
    })

    it('waits for cookie rotation before logout and ignores the late response', async () => {
        const { fetch, result, status, paths } = setup(tokens(), Response.json(profile))
        await status('authenticated')
        let finish!: (response: Response) => void
        const pending = new Promise<Response>((resolve) => {
            finish = resolve
        })
        fetch
            .mockResolvedValueOnce(denied())
            .mockReturnValueOnce(pending)
            .mockResolvedValueOnce(success())

        const request = result.current.request?.('GET', '/orders').catch(() => undefined)
        await waitFor(() => expect(fetch).toHaveBeenCalledTimes(4))

        await act(async () => {
            const closing = result.current.logout()
            await Promise.resolve()
            expect(paths().at(-1)).toBe('/auth/refresh')
            finish(tokens())
            await Promise.all([closing, request])
        })

        expect(result.current.status).toBe('anonymous')
        expect(paths().slice(2)).toEqual(['/orders', '/auth/refresh', '/auth/logout'])
    })

    it('rejects malformed login tokens without sending a profile request', async () => {
        const { fetch, result, status, paths } = setup(denied())
        await status('anonymous')
        fetch.mockResolvedValueOnce(Response.json({ token_type: 'Bearer' }))

        await act(async () => {
            await expect(result.current.login(credentials)).rejects.toMatchObject({
                code: 'INVALID_RESPONSE',
            })
        })

        expect(result.current.status).toBe('anonymous')
        expect(paths()).toEqual(['/auth/refresh', '/auth/login'])
    })

    it('does not authenticate with an incomplete profile', async () => {
        const { result, status } = setup(tokens(), Response.json({ id: '42' }))

        await status('error')

        expect(result.current.user).toBeNull()
        expect(result.current.request).toBeNull()
    })

    it('keeps a late login from restoring the session after logout', async () => {
        const { fetch, result, status, paths } = setup(denied())
        await status('anonymous')

        let finish!: (response: Response) => void
        const pending = new Promise<Response>((resolve) => {
            finish = resolve
        })
        fetch.mockReturnValueOnce(pending).mockResolvedValueOnce(success())

        await act(async () => {
            const login = result.current.login(credentials)
            const logout = result.current.logout()
            await Promise.resolve()
            expect(paths().at(-1)).toBe('/auth/login')

            finish(tokens())
            await Promise.all([login, logout])
        })

        expect(paths()).toEqual(['/auth/refresh', '/auth/login', '/auth/logout'])
        expect(result.current.status).toBe('anonymous')
    })

    it.each([
        { id: 'not-an-id' },
        { id: '0' },
        { id: '9223372036854775808' },
        { id: 42 },
        { permissions: -1 },
        { permissions: 2 ** 31 },
        { permissions: 1.5 },
        { roles: [1] },
    ])('rejects incorrect profile fields %#', async (fields) => {
        const { result, status } = setup(tokens(), Response.json({ ...profile, ...fields }))

        await status('error')
        expect(result.current.user).toBeNull()
    })

    it('never replays a transfer under a different account even without tab notifications', async () => {
        vi.stubGlobal('BroadcastChannel', undefined)
        const { result, fetch, cache, status, paths } = setup(tokens(), Response.json(profile))
        await status('authenticated')
        cache.setQueryData(['private'], profile)
        const request = result.current.request!
        fetch
            .mockResolvedValueOnce(denied())
            .mockResolvedValueOnce(
                Response.json({ access_token: 'other', token_type: 'Bearer', expires_in: 60 }),
            )
            .mockResolvedValueOnce(Response.json({ ...profile, id: '43' }))

        await act(async () => {
            const transfer = request('POST', '/transfers', {
                idempotencyKey: 'transfer-1',
                body: { asset_id: '1', direction: 'DEPOSIT', amount: '10' },
            })
            await expect(transfer).rejects.toMatchObject({ code: 'SESSION_CHANGED' })
        })

        expect(paths().slice(2)).toEqual(['/transfers', '/auth/refresh', '/auth/me'])
        expect(new Headers(fetch.mock.calls[4]?.[1]?.headers).get('Authorization')).toBe(
            'Bearer other',
        )
        expect(result.current.status).toBe('anonymous')
        expect(cache.getQueryData(['private'])).toBeUndefined()
        await expect(request('GET', '/orders')).rejects.toMatchObject({ code: 'SESSION_CLOSED' })
    })

    it('checks the profile once before replaying concurrent requests for the same user', async () => {
        const { result, fetch, status, paths } = setup(tokens(), Response.json(profile))
        await status('authenticated')
        const request = result.current.request!
        fetch
            .mockResolvedValueOnce(denied())
            .mockResolvedValueOnce(denied())
            .mockResolvedValueOnce(tokens())
            .mockResolvedValueOnce(Response.json({ ...profile, permissions: 1 }))
            .mockResolvedValueOnce(Response.json({ items: [] }))
            .mockResolvedValueOnce(Response.json({ items: [] }))

        await act(async () => {
            await Promise.all([request('GET', '/orders'), request('GET', '/orders')])
        })

        expect(paths().slice(2)).toEqual([
            '/orders',
            '/orders',
            '/auth/refresh',
            '/auth/me',
            '/orders',
            '/orders',
        ])
        expect(result.current.user?.permissions).toBe(1)
    })

    it.each(['login', 'logout'])('invalidates cached data on %s from another tab', async (data) => {
        const { result, status, cache, paths } = setup(tokens(), Response.json(profile))
        await status('authenticated')
        cache.setQueryData(['private'], profile)

        const otherTab = new BroadcastChannel('exchange.session')
        try {
            otherTab.postMessage(data)
            await status('anonymous')
        } finally {
            otherTab.close()
        }

        expect(result.current.user).toBeNull()
        expect(cache.getQueryData(['private'])).toBeUndefined()
        expect(paths()).toEqual(['/auth/refresh', '/auth/me'])
    })

    it('broadcasts only the event names on login and logout', async () => {
        const { result, status, fetch } = setup(denied())
        await status('anonymous')
        fetch
            .mockResolvedValueOnce(tokens())
            .mockResolvedValueOnce(Response.json(profile))
            .mockResolvedValueOnce(success())

        const otherTab = new BroadcastChannel('exchange.session')
        const messages: unknown[] = []
        otherTab.onmessage = ({ data }) => messages.push(data)

        try {
            await act(() => result.current.login(credentials))
            await act(() => result.current.logout())
            await waitFor(() => expect(messages).toEqual(['login', 'logout']))
        } finally {
            otherTab.close()
        }
    })
})
