import { afterEach, describe, expect, expectTypeOf, it, vi } from 'vitest'
import { createApiClient } from './client'
import type { components } from './generated'

const body = { id: '9223372036854775807', amount: '12.00000000000000000001' }
const failure = { code: 'INVALID_TOKEN', message: 'Invalid session', correlation_id: 'request-1' }
const unauthorized = () => Response.json(failure, { status: 401 })
const tokens = () => Response.json({ access_token: 'new', token_type: 'Bearer', expires_in: 60 })
const orderBody = {
    market_id: '10',
    side: 'BUY' as const,
    order_type: 'LIMIT' as const,
    quantity: '1',
    price: '1',
}
const order = {
    id: '1',
    market_id: '10',
    side: 'BUY' as const,
    order_type: 'LIMIT' as const,
    status: 'OPEN' as const,
    quantity: '1',
    filled_quantity: '0',
    remaining_quantity: '1',
    price: '1',
    created_at: '2026-01-02T03:04:05Z',
    updated_at: null,
    matching_pending: false,
}

function deferred<T>() {
    let resolve!: (value: T) => void
    const promise = new Promise<T>((finish) => {
        resolve = finish
    })

    return { promise, resolve }
}

function setup() {
    const fetch = vi.fn<typeof globalThis.fetch>()
    vi.stubGlobal('fetch', fetch)
    const onExpired = vi.fn()
    const api = createApiClient({ accessToken: 'old', onExpired })
    return { api, fetch, onExpired }
}

afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
})

describe('API client', () => {
    it('preserves bigint, decimal and UTC strings and infers the response', async () => {
        const { api, fetch } = setup()
        const echo = { ...body, checked_at: '2026-12-22T16:20:00.000000Z' }
        fetch.mockResolvedValueOnce(Response.json(echo))
        const result = await api.request('POST', '/demo/echo', { body })
        expectTypeOf(result).toEqualTypeOf<components['schemas']['EchoResponse']>()
        expect(result).toEqual(echo)
        expect(fetch.mock.calls[0]?.[1]).toMatchObject({
            body: JSON.stringify(body),
            credentials: 'omit',
        })
        expect(new Headers(fetch.mock.calls[0]?.[1]?.headers).has('Authorization')).toBe(false)
    })

    it('serializes numeric market parameters and omits absent cursors', async () => {
        const { api, fetch } = setup()
        fetch.mockImplementation(async () => Response.json({}))
        const path = { id: '42' }

        await api.request('GET', '/markets/{id}/trades', { path, query: { limit: 20 } })
        await api.request('GET', '/markets/{id}/order-book', { path, query: { depth: 10 } })

        expect(fetch.mock.calls[0]?.[0]).toMatch(/markets\/42\/trades\?limit=20$/)
        expect(fetch.mock.calls[1]?.[0]).toMatch(/markets\/42\/order-book\?depth=10$/)
    })

    it('encodes paths and cursors and attaches bearer only to protected endpoints', async () => {
        const { api, fetch } = setup()
        fetch.mockImplementation(async () => Response.json({}))
        await api.request('GET', '/orders/{id}', { path: { id: 'a/b' } })
        await api.request('GET', '/orders', { query: { before: 'a+b&c' } })
        expect(fetch.mock.calls[0]?.[0]).toMatch(/\/orders\/a%2Fb$/)
        expect(fetch.mock.calls[1]?.[0]).toMatch(/\/orders\?before=a%2Bb%26c$/)
        expect(new Headers(fetch.mock.calls[0]?.[1]?.headers).get('Authorization')).toBe(
            'Bearer old',
        )
    })

    it('handles cookie endpoints, 204 and login failures without refresh', async () => {
        const { api, fetch } = setup()
        fetch
            .mockResolvedValueOnce(unauthorized())
            .mockResolvedValueOnce(new Response(null, { status: 204 }))
        await expect(
            api.request('POST', '/auth/login', {
                body: { email: 'a@example.org', password: 'test' },
            }),
        ).rejects.toMatchObject({ ...failure, status: 401 })
        expect(await api.request('POST', '/auth/logout')).toBeUndefined()
        expect(fetch).toHaveBeenCalledTimes(2)
        for (const [, init] of fetch.mock.calls) {
            expect(init?.credentials).toBe('include')
            const headers = new Headers(init?.headers)
            expect(headers.get('X-CSRF-Protection')).toBe('1')
            expect(headers.has('Authorization')).toBe(false)
        }
    })

    it('shares refresh across 401s and keeps the idempotency key on replay', async () => {
        const { api, fetch } = setup()
        fetch.mockImplementation(async (url, init) => {
            if (String(url).endsWith('/auth/refresh')) {
                return tokens()
            }
            return new Headers(init?.headers).get('Authorization') === 'Bearer new'
                ? Response.json({})
                : unauthorized()
        })
        await Promise.all([
            api.request('GET', '/auth/me'),
            api.request('POST', '/transfers', {
                idempotencyKey: 'operation-1',
                body: { asset_id: '1', direction: 'DEPOSIT', amount: '1.00' },
            }),
        ])
        expect(fetch).toHaveBeenCalledTimes(5)
        const transfers = fetch.mock.calls.filter(([url]) => String(url).endsWith('/transfers'))
        expect(transfers).toHaveLength(2)
        for (const [, init] of transfers) {
            expect(new Headers(init?.headers).get('Idempotency-Key')).toBe('operation-1')
        }
    })

    it('stops after one replay', async () => {
        const { api, fetch, onExpired } = setup()
        fetch
            .mockResolvedValueOnce(unauthorized())
            .mockResolvedValueOnce(tokens())
            .mockResolvedValueOnce(unauthorized())
        await expect(api.request('GET', '/auth/me')).rejects.toMatchObject({ status: 401 })
        expect(fetch).toHaveBeenCalledTimes(3)
        expect(onExpired).toHaveBeenCalledOnce()
    })

    it('does not loop when refresh is rejected', async () => {
        const { api, fetch, onExpired } = setup()
        fetch.mockImplementation(async () => unauthorized())
        await expect(api.request('GET', '/auth/me')).rejects.toMatchObject({ status: 401 })
        expect(fetch).toHaveBeenCalledTimes(2)
        expect(onExpired).toHaveBeenCalledOnce()
    })

    it('never replays POST /orders after a 401 even when refresh succeeds', async () => {
        const { api, fetch, onExpired } = setup()
        fetch.mockResolvedValueOnce(unauthorized()).mockResolvedValueOnce(tokens())

        await expect(api.request('POST', '/orders', { body: orderBody })).rejects.toMatchObject({
            status: 401,
        })
        expect(fetch).toHaveBeenCalledTimes(2)
        expect(fetch.mock.calls.filter(([url]) => String(url).endsWith('/orders'))).toHaveLength(1)
        expect(
            fetch.mock.calls.filter(([url]) => String(url).endsWith('/auth/refresh')),
        ).toHaveLength(1)
        expect(onExpired).not.toHaveBeenCalled()
    })

    it('never replays POST /orders when refresh is rejected and expires the session', async () => {
        const { api, fetch, onExpired } = setup()
        fetch.mockImplementation(async () => unauthorized())

        await expect(api.request('POST', '/orders', { body: orderBody })).rejects.toMatchObject({
            status: 401,
        })
        expect(fetch).toHaveBeenCalledTimes(2)
        expect(fetch.mock.calls.filter(([url]) => String(url).endsWith('/orders'))).toHaveLength(1)
        expect(onExpired).toHaveBeenCalledOnce()
    })

    it('refreshes after an explicit 401 on POST /orders without replaying it', async () => {
        const { api, fetch, onExpired } = setup()
        fetch.mockResolvedValueOnce(unauthorized()).mockResolvedValueOnce(tokens())

        await expect(api.request('POST', '/orders', { body: orderBody })).rejects.toMatchObject({
            status: 401,
            code: 'INVALID_TOKEN',
        })
        expect(fetch).toHaveBeenCalledTimes(2)
        expect(fetch.mock.calls.filter(([url]) => String(url).endsWith('/orders'))).toHaveLength(1)
        expect(
            fetch.mock.calls.filter(([url]) => String(url).endsWith('/auth/refresh')),
        ).toHaveLength(1)
        expect(onExpired).not.toHaveBeenCalled()
    })

    it('reports an explicit 401 POST /orders as authorization failure even if refresh fails', async () => {
        const { api, fetch, onExpired } = setup()
        fetch
            .mockResolvedValueOnce(unauthorized())
            .mockResolvedValueOnce(
                Response.json(
                    { code: 'DB_UNAVAILABLE', message: 'unavailable', correlation_id: 'request-2' },
                    { status: 503 },
                ),
            )

        await expect(api.request('POST', '/orders', { body: orderBody })).rejects.toMatchObject({
            status: 401,
            code: 'INVALID_TOKEN',
        })
        expect(fetch).toHaveBeenCalledTimes(2)
        expect(fetch.mock.calls.filter(([url]) => String(url).endsWith('/orders'))).toHaveLength(1)
        expect(onExpired).not.toHaveBeenCalled()
    })

    it('reports SESSION_CLOSED when the session closes after an accepted POST /orders', async () => {
        const { api, fetch } = setup()
        const accepted = deferred<Response>()
        fetch.mockReturnValueOnce(accepted.promise)

        const request = api.request('POST', '/orders', { body: orderBody })
        await vi.waitFor(() => expect(fetch).toHaveBeenCalledOnce())
        await api.close()
        accepted.resolve(Response.json(order, { status: 201 }))

        await expect(request).rejects.toMatchObject({ status: 401, code: 'SESSION_CLOSED' })
        expect(fetch).toHaveBeenCalledOnce()
    })

    it('cancels a POST /orders waiting for refresh without replaying it', async () => {
        const { api, fetch } = setup()
        const controller = new AbortController()
        const rotation = deferred<Response>()
        fetch.mockResolvedValueOnce(unauthorized()).mockReturnValueOnce(rotation.promise)

        const request = api.request('POST', '/orders', {
            body: orderBody,
            signal: controller.signal,
        })
        await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(2))
        controller.abort()

        await expect(request).rejects.toMatchObject({ name: 'AbortError' })
        expect(fetch.mock.calls.filter(([url]) => String(url).endsWith('/orders'))).toHaveLength(1)
        rotation.resolve(tokens())
        await Promise.resolve()
        expect(fetch).toHaveBeenCalledTimes(2)
    })

    it.each([
        'id',
        'market_id',
        'side',
        'order_type',
        'status',
        'quantity',
        'filled_quantity',
        'remaining_quantity',
        'price',
        'created_at',
        'updated_at',
        'matching_pending',
    ])('rejects a POST /orders success response missing required field: %s', async (field) => {
        const { api, fetch } = setup()
        const data = { ...order } as Record<string, unknown>
        delete data[field]
        fetch.mockResolvedValueOnce(Response.json(data, { status: 201 }))

        await expect(api.request('POST', '/orders', { body: orderBody })).rejects.toMatchObject({
            code: 'INVALID_RESPONSE',
            status: 201,
        })
        expect(fetch).toHaveBeenCalledOnce()
    })

    it.each([
        { label: 'non-object', data: null },
        { label: 'empty object', data: {} },
        { label: 'unknown status', data: { ...order, status: 'UNKNOWN' } },
        { label: 'invalid pending flag', data: { ...order, matching_pending: 'false' } },
        { label: 'invalid side', data: { ...order, side: 'HOLD' } },
        { label: 'invalid order type', data: { ...order, order_type: 'STOP' } },
        { label: 'numeric id', data: { ...order, id: 1 } },
        { label: 'invalid quantity type', data: { ...order, quantity: 1 } },
        { label: 'invalid price type', data: { ...order, price: 1 } },
        { label: 'invalid updated_at type', data: { ...order, updated_at: 1 } },
    ])('rejects an invalid POST /orders success response: $label', async ({ data }) => {
        const { api, fetch } = setup()
        fetch.mockResolvedValueOnce(Response.json(data, { status: 201 }))

        await expect(api.request('POST', '/orders', { body: orderBody })).rejects.toMatchObject({
            code: 'INVALID_RESPONSE',
            status: 201,
        })
        expect(fetch).toHaveBeenCalledOnce()
    })

    it.each(['TIMEOUT', 'NETWORK_ERROR'] as const)(
        'never replays POST /orders after %s',
        async (code) => {
            const { api, fetch } = setup()
            fetch.mockRejectedValueOnce(
                code === 'TIMEOUT'
                    ? new DOMException('timeout', 'TimeoutError')
                    : new TypeError('offline'),
            )

            await expect(api.request('POST', '/orders', { body: orderBody })).rejects.toMatchObject(
                { code },
            )
            expect(fetch).toHaveBeenCalledOnce()
        },
    )

    it('accepts CANCELED as a successful POST /orders response', async () => {
        const { api, fetch } = setup()
        const canceled = { ...order, status: 'CANCELED' as const, remaining_quantity: '0' }
        fetch.mockResolvedValueOnce(Response.json(canceled, { status: 201 }))

        await expect(api.request('POST', '/orders', { body: orderBody })).resolves.toEqual(canceled)
    })

    it('stops GET after refresh while a concurrent POST /orders still does not replay', async () => {
        const { api, fetch } = setup()
        fetch.mockImplementation(async (url, init) => {
            if (String(url).endsWith('/auth/refresh')) {
                return tokens()
            }
            if (String(url).endsWith('/orders')) {
                return unauthorized()
            }
            return new Headers(init?.headers).get('Authorization') === 'Bearer new'
                ? Response.json({ id: '1' })
                : unauthorized()
        })

        const [profile, placement] = await Promise.allSettled([
            api.request('GET', '/auth/me'),
            api.request('POST', '/orders', { body: orderBody }),
        ])
        expect(profile).toMatchObject({ status: 'fulfilled' })
        expect(placement).toMatchObject({ status: 'rejected' })
        expect(fetch.mock.calls.filter(([url]) => String(url).endsWith('/orders'))).toHaveLength(1)
        expect(fetch.mock.calls.filter(([url]) => String(url).endsWith('/auth/me'))).toHaveLength(2)
    })

    it('does not expire the session on a gateway failure or expose non-JSON bodies', async () => {
        const { api, fetch, onExpired } = setup()
        fetch.mockResolvedValueOnce(unauthorized()).mockResolvedValueOnce(
            new Response('private proxy details', {
                status: 503,
                headers: { 'X-Correlation-Id': 'proxy-1' },
            }),
        )
        await expect(api.request('GET', '/auth/me')).rejects.toMatchObject({
            status: 503,
            correlation_id: 'proxy-1',
            message: expect.not.stringContaining('private'),
        })
        expect(onExpired).not.toHaveBeenCalled()
    })

    it.each([
        [new TypeError('offline'), 'NETWORK_ERROR'],
        [new DOMException('timeout', 'TimeoutError'), 'TIMEOUT'],
    ] as const)('never retries failed writes: %s', async (error, code) => {
        const { api, fetch } = setup()
        fetch.mockRejectedValueOnce(error)
        await expect(api.request('POST', '/demo/echo', { body })).rejects.toMatchObject({ code })
        expect(fetch).toHaveBeenCalledOnce()
    })

    it('preserves cancellation', async () => {
        const { api, fetch } = setup()
        await expect(
            api.request('GET', '/orders', { signal: AbortSignal.abort() }),
        ).rejects.toMatchObject({ name: 'AbortError' })
        expect(fetch).not.toHaveBeenCalled()
    })

    it('rejects malformed JSON on success', async () => {
        const { api, fetch } = setup()
        fetch.mockResolvedValueOnce(new Response('<html>'))
        await expect(api.request('GET', '/orders')).rejects.toMatchObject({
            code: 'INVALID_RESPONSE',
        })
    })

    it('waits for pending rotation on close and never replays a stale request', async () => {
        const { api, fetch } = setup()
        const rotation = deferred<Response>()

        fetch.mockResolvedValueOnce(unauthorized()).mockReturnValueOnce(rotation.promise)
        const request = api.request('GET', '/auth/me')
        await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(2))
        const closed = vi.fn()
        const closing = api.close().then(closed)
        await Promise.resolve()
        expect(closed).not.toHaveBeenCalled()
        rotation.resolve(tokens())
        await expect(request).rejects.toMatchObject({ status: 401 })
        await closing
        expect(fetch).toHaveBeenCalledTimes(2)
        await expect(api.refresh()).rejects.toMatchObject({ code: 'SESSION_CLOSED' })
    })

    it('restores a session through cookie refresh without exposing credentials to the caller', async () => {
        const { fetch } = setup()
        const api = createApiClient()
        fetch.mockResolvedValueOnce(tokens()).mockResolvedValueOnce(Response.json({}))
        expect(await api.refresh()).toBeUndefined()
        await api.request('GET', '/auth/me')
        expect(fetch.mock.calls[0]?.[1]?.credentials).toBe('include')
        expect(new Headers(fetch.mock.calls[0]?.[1]?.headers).get('X-CSRF-Protection')).toBe('1')
        expect(new Headers(fetch.mock.calls[1]?.[1]?.headers).get('Authorization')).toBe(
            'Bearer new',
        )
    })

    it('normalizes timeouts from AbortSignal.timeout', async () => {
        const { api, fetch } = setup()
        const signal = AbortSignal.abort(new DOMException('timeout', 'TimeoutError'))
        await expect(api.request('GET', '/orders', { signal })).rejects.toMatchObject({
            code: 'TIMEOUT',
        })
        expect(fetch).not.toHaveBeenCalled()
    })

    it('cancels one caller without interrupting another caller during refresh', async () => {
        const { api, fetch } = setup()
        const controller = new AbortController()
        const rotation = deferred<Response>()

        fetch
            .mockResolvedValueOnce(unauthorized())
            .mockResolvedValueOnce(unauthorized())
            .mockReturnValueOnce(rotation.promise)
            .mockResolvedValueOnce(Response.json({ items: [], next_before: null }))
        const canceled = api.request('GET', '/auth/me', { signal: controller.signal })
        const other = api.request('GET', '/orders')
        await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(3))
        controller.abort()
        await expect(canceled).rejects.toMatchObject({ name: 'AbortError' })
        rotation.resolve(tokens())
        await expect(other).resolves.toMatchObject({ items: [] })
        expect(fetch).toHaveBeenCalledTimes(4)
    })

    it.each([
        { access_token: '   ', token_type: 'Bearer', expires_in: 60 },
        { access_token: 'new', token_type: 'Bearer' },
        { access_token: 'new', token_type: 'Bearer', expires_in: 0 },
        { access_token: 'new', token_type: 'Bearer', expires_in: 1.5 },
        { access_token: 'new', token_type: 'Basic', expires_in: 60 },
    ])('rejects invalid refresh response %# without replacing the token', async (data) => {
        const { api, fetch } = setup()
        fetch.mockResolvedValueOnce(Response.json(data)).mockResolvedValueOnce(Response.json({}))

        await expect(api.refresh()).rejects.toMatchObject({ code: 'INVALID_RESPONSE' })
        await api.request('GET', '/auth/me')

        const headers = new Headers(fetch.mock.calls[1]?.[1]?.headers)
        expect(headers.get('Authorization')).toBe('Bearer old')
    })

    it('blocks direct refresh even for untyped callers', async () => {
        const { api, fetch } = setup()

        // @ts-expect-error Имитируем вызов из JavaScript без проверки типов.
        await expect(api.request('POST', '/auth/refresh')).rejects.toThrow(TypeError)
        expect(fetch).not.toHaveBeenCalled()
    })

    it('bounds the shared refresh and releases close without retrying on timeout', async () => {
        const { api, fetch, onExpired } = setup()
        const controller = new AbortController()
        const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(controller.signal)
        fetch.mockImplementationOnce(
            (_, init) =>
                new Promise<Response>((_, reject) => {
                    const signal = init?.signal
                    signal?.addEventListener('abort', () => reject(signal.reason), { once: true })
                }),
        )

        const rotation = api.refresh()
        expect(timeout).toHaveBeenCalledWith(10_000)
        const closing = api.close()
        controller.abort(new DOMException('timeout', 'TimeoutError'))

        await expect(rotation).rejects.toMatchObject({ code: 'TIMEOUT' })
        await closing
        expect(fetch).toHaveBeenCalledOnce()
        expect(onExpired).not.toHaveBeenCalled()
    })

    it('shares the failed rotation with late 401s but allows a new attempt', async () => {
        const { api, fetch } = setup()
        const late = deferred<Response>()
        const timeout = new DOMException('timeout', 'TimeoutError')
        fetch
            .mockResolvedValueOnce(unauthorized())
            .mockReturnValueOnce(late.promise)
            .mockRejectedValueOnce(timeout)
            .mockResolvedValueOnce(tokens())

        const first = api.request('GET', '/auth/me')
        const second = api.request('GET', '/orders')

        await expect(first).rejects.toMatchObject({ code: 'TIMEOUT' })
        late.resolve(unauthorized())
        await expect(second).rejects.toMatchObject({ code: 'TIMEOUT' })
        expect(fetch).toHaveBeenCalledTimes(3)

        await api.refresh()
        expect(fetch).toHaveBeenCalledTimes(4)
    })

    it('reuses a successful rotation when the second 401 arrives late', async () => {
        const { api, fetch } = setup()
        const late = deferred<Response>()
        fetch
            .mockResolvedValueOnce(unauthorized())
            .mockReturnValueOnce(late.promise)
            .mockResolvedValueOnce(tokens())
            .mockResolvedValueOnce(Response.json({}))
            .mockResolvedValueOnce(Response.json({ items: [], next_before: null }))

        const first = api.request('GET', '/auth/me')
        const second = api.request('GET', '/orders')

        await first
        late.resolve(unauthorized())
        await expect(second).resolves.toMatchObject({ items: [] })
        expect(fetch).toHaveBeenCalledTimes(5)
    })

    it.each(['initial', 'replayed'])('discards a late %s profile after close', async (phase) => {
        const { api, fetch } = setup()
        const late = deferred<Response>()
        const started = deferred<void>()

        if (phase === 'replayed') {
            fetch.mockResolvedValueOnce(unauthorized()).mockResolvedValueOnce(tokens())
        }

        fetch.mockImplementationOnce(() => {
            started.resolve()
            return late.promise
        })

        const profile = api.request('GET', '/auth/me')
        await started.promise
        await api.close()
        late.resolve(Response.json({ id: '1' }))

        await expect(profile).rejects.toMatchObject({ code: 'SESSION_CLOSED' })
    })

    it('blocks protected requests after close but still permits logout', async () => {
        const { api, fetch } = setup()
        fetch.mockResolvedValueOnce(new Response(null, { status: 204 }))

        await api.close()
        await expect(api.request('GET', '/orders')).rejects.toMatchObject({
            code: 'SESSION_CLOSED',
        })
        expect(fetch).not.toHaveBeenCalled()

        await api.request('POST', '/auth/logout')
        expect(fetch).toHaveBeenCalledOnce()
    })
})
