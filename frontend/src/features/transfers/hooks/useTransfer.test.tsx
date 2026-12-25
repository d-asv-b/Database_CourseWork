// @vitest-environment jsdom
import type { ReactNode } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { accountsKeys } from '@/features/accounts/hooks/queries'
import { marketKeys } from '@/features/market/hooks/queries'
import { ApiError } from '@/shared/api/error'
import type { TransferBody } from '../types'
import { useTransfer } from './useTransfer'

type RequestFn = (method: string, endpoint: string, options?: unknown) => Promise<unknown>

const mocks = vi.hoisted(() => ({
    request: vi.fn<RequestFn>(),
    user: { id: '1' } as { id: string } | null,
    active: null as RequestFn | null,
}))

vi.mock('@/features/auth/session/useAuth', () => ({
    useAuth: () => ({ request: mocks.active, user: mocks.user }),
}))

const deposit: TransferBody = { asset_id: '1', direction: 'DEPOSIT', amount: '10.5' }
const withdrawal: TransferBody = { asset_id: '2', direction: 'WITHDRAW', amount: '2' }

const transfer = {
    id: '7',
    account_id: '3',
    asset_id: '1',
    amount: '10.5',
    direction: 'DEPOSIT' as const,
    request_key: 'key',
    status: 'COMPLETED' as const,
    created_at: '2026-01-02T03:04:05Z',
    completed_at: '2026-01-02T03:04:06Z',
}

const unknownResult = 'Результат перевода неизвестен. Повторите операцию с тем же ключом.'
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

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

function callOptions(call: unknown) {
    return (call as [string, string, { idempotencyKey: string; body: TransferBody }])[2]
}

beforeEach(() => {
    mocks.request.mockReset()
    mocks.active = mocks.request
    mocks.user = { id: '1' }
})

afterEach(() => {
    cleanup()
})

describe('useTransfer', () => {
    it('submits a new operation with a UUID key and invalidates wallet queries on success', async () => {
        mocks.request.mockResolvedValue(transfer)
        const { client, Wrapper } = setup()
        const invalidate = vi.spyOn(client, 'invalidateQueries')
        const { result } = renderHook(() => useTransfer(), { wrapper: Wrapper })

        expect(result.current.status).toBe('idle')
        expect(result.current.message).toBe('')

        let pending!: Promise<void>
        act(() => {
            pending = result.current.submit(deposit)
        })

        expect(result.current.status).toBe('pending')
        await act(async () => {
            await pending
        })

        expect(result.current.status).toBe('success')
        expect(result.current.message).toBe('Пополнение выполнено')
        expect(mocks.request).toHaveBeenCalledTimes(1)

        const [method, endpoint, options] = mocks.request.mock.calls[0] as [
            string,
            string,
            { idempotencyKey: string; body: TransferBody; signal?: AbortSignal },
        ]
        expect(method).toBe('POST')
        expect(endpoint).toBe('/transfers')
        expect(options.idempotencyKey).toMatch(uuid)
        expect(options.body).toEqual(deposit)
        expect(options.signal).toBeInstanceOf(AbortSignal)

        await waitFor(() => {
            expect(invalidate).toHaveBeenCalledWith({ queryKey: accountsKeys.all })
            expect(invalidate).toHaveBeenCalledWith({ queryKey: ['transfers'] })
        })
        expect(invalidate).not.toHaveBeenCalledWith({ queryKey: marketKeys.assets() })
    })

    it('blocks synchronous double submit and retry while the operation is pending', async () => {
        const pending = deferred<typeof transfer>()
        mocks.request.mockReturnValue(pending.promise)
        const { Wrapper } = setup()
        const { result } = renderHook(() => useTransfer(), { wrapper: Wrapper })

        let first!: Promise<void>
        let second!: Promise<void>
        let retry!: Promise<void>
        act(() => {
            first = result.current.submit(deposit)
            second = result.current.submit(deposit)
            retry = result.current.retry()
        })

        expect(result.current.status).toBe('pending')
        await waitFor(() => expect(mocks.request).toHaveBeenCalledTimes(1))
        expect(result.current.status).toBe('pending')

        await act(async () => {
            pending.resolve(transfer)
            await Promise.all([first, second, retry])
        })

        expect(mocks.request).toHaveBeenCalledTimes(1)
        expect(result.current.status).toBe('success')
    })

    it.each([
        {
            error: new ApiError(409, 'IDEMPOTENCY_CONFLICT', 'different body'),
            message: 'Ключ операции уже использован для другого перевода',
        },
        {
            error: new ApiError(422, 'TRANSFER_REJECTED', 'rejected'),
            message: 'Сервер отклонил перевод',
        },
        {
            error: new ApiError(422, 'INVALID_TRANSFER', 'precision'),
            message: 'Сумма должна быть положительной и соответствовать точности актива',
        },
    ])(
        'treats $error.code as a confirmed rejection and clears the operation',
        async ({ error, message }) => {
            mocks.request.mockRejectedValueOnce(error)
            const { client, Wrapper } = setup()
            const invalidate = vi.spyOn(client, 'invalidateQueries')
            const { result } = renderHook(() => useTransfer(), { wrapper: Wrapper })

            await act(async () => {
                await result.current.submit(deposit)
            })

            expect(result.current.status).toBe('error')
            expect(result.current.message).toBe(message)
            expect(mocks.request).toHaveBeenCalledTimes(1)
            await waitFor(() => {
                expect(invalidate).toHaveBeenCalledWith({ queryKey: accountsKeys.all })
                expect(invalidate).toHaveBeenCalledWith({ queryKey: ['transfers'] })
            })

            await act(async () => {
                await result.current.retry()
            })
            expect(mocks.request).toHaveBeenCalledTimes(1)

            mocks.request.mockResolvedValueOnce(transfer)
            await act(async () => {
                await result.current.submit(deposit)
            })

            expect(mocks.request).toHaveBeenCalledTimes(2)
            const firstKey = callOptions(mocks.request.mock.calls[0]).idempotencyKey
            const secondKey = callOptions(mocks.request.mock.calls[1]).idempotencyKey
            expect(firstKey).toMatch(uuid)
            expect(secondKey).toMatch(uuid)
            expect(secondKey).not.toBe(firstKey)
        },
    )

    it('refreshes the asset catalog when the server reports an unknown asset', async () => {
        mocks.request.mockRejectedValueOnce(new ApiError(404, 'ASSET_NOT_FOUND', 'missing'))
        const { client, Wrapper } = setup()
        const invalidate = vi.spyOn(client, 'invalidateQueries')
        const { result } = renderHook(() => useTransfer(), { wrapper: Wrapper })

        await act(async () => {
            await result.current.submit(deposit)
        })

        expect(result.current.status).toBe('error')
        expect(result.current.message).toBe('Актив не найден')
        await waitFor(() => {
            expect(invalidate).toHaveBeenCalledWith({ queryKey: accountsKeys.all })
            expect(invalidate).toHaveBeenCalledWith({ queryKey: ['transfers'] })
            expect(invalidate).toHaveBeenCalledWith({ queryKey: marketKeys.assets() })
        })
    })

    it.each([
        ['COMMIT_UNKNOWN', new ApiError(500, 'COMMIT_UNKNOWN', 'unknown')],
        ['TIMEOUT', new ApiError(0, 'TIMEOUT', 'timeout')],
        ['NETWORK_ERROR', new ApiError(0, 'NETWORK_ERROR', 'offline')],
        ['INVALID_RESPONSE', new ApiError(201, 'INVALID_RESPONSE', 'unreadable')],
        ['unexpected', new Error('unexpected')],
    ])('marks %s as unknown without automatic retries', async (_name, error) => {
        mocks.request.mockRejectedValueOnce(error)
        const { client, Wrapper } = setup()
        const invalidate = vi.spyOn(client, 'invalidateQueries')
        const { result } = renderHook(() => useTransfer(), { wrapper: Wrapper })

        await act(async () => {
            await result.current.submit(deposit)
            await Promise.resolve()
        })

        expect(result.current.status).toBe('unknown')
        expect(result.current.message).toBe(unknownResult)
        expect(mocks.request).toHaveBeenCalledTimes(1)
        expect(invalidate).not.toHaveBeenCalled()

        act(() => {
            result.current.clear()
        })
        expect(result.current.status).toBe('unknown')
        expect(result.current.message).toBe(unknownResult)
    })

    it('retries manually with the same key and an in-memory body snapshot', async () => {
        mocks.request
            .mockRejectedValueOnce(new ApiError(500, 'COMMIT_UNKNOWN', 'unknown'))
            .mockResolvedValueOnce(transfer)
        const { Wrapper } = setup()
        const { result } = renderHook(() => useTransfer(), { wrapper: Wrapper })
        const body: TransferBody = { ...deposit }

        await act(async () => {
            await result.current.submit(body)
        })

        expect(result.current.status).toBe('unknown')
        const originalKey = callOptions(mocks.request.mock.calls[0]).idempotencyKey

        body.amount = '999'
        await act(async () => {
            await result.current.submit(withdrawal)
        })
        expect(mocks.request).toHaveBeenCalledTimes(1)

        await act(async () => {
            await result.current.retry()
        })

        expect(mocks.request).toHaveBeenCalledTimes(2)
        const retryOptions = callOptions(mocks.request.mock.calls[1])
        expect(retryOptions.idempotencyKey).toBe(originalKey)
        expect(retryOptions.body).toEqual(deposit)
        expect(result.current.status).toBe('success')
        expect(result.current.message).toBe('Пополнение выполнено')

        await act(async () => {
            await result.current.retry()
        })
        expect(mocks.request).toHaveBeenCalledTimes(2)
    })

    it.each([
        new ApiError(401, 'INVALID_TOKEN', 'expired'),
        new ApiError(403, 'FORBIDDEN', 'forbidden'),
        new ApiError(429, 'RATE_LIMITED', 'slow down'),
    ])(
        'keeps the unknown outcome when a retry is refused with $code until a proven result',
        async (retryError) => {
            mocks.request
                .mockRejectedValueOnce(new ApiError(500, 'COMMIT_UNKNOWN', 'unknown'))
                .mockRejectedValueOnce(retryError)
                .mockRejectedValueOnce(retryError)
                .mockResolvedValueOnce(transfer)
            const { Wrapper } = setup()
            const { result } = renderHook(() => useTransfer(), { wrapper: Wrapper })

            await act(async () => {
                await result.current.submit(deposit)
            })

            expect(result.current.status).toBe('unknown')
            const originalKey = callOptions(mocks.request.mock.calls[0]).idempotencyKey

            await act(async () => {
                await result.current.submit(withdrawal)
                await result.current.retry()
            })

            expect(result.current.status).toBe('unknown')
            expect(result.current.message).toBe(unknownResult)
            expect(result.current.message.toLowerCase()).not.toContain('обновите страницу')
            expect(result.current.message.toLowerCase()).not.toContain('перезагруз')
            expect(mocks.request).toHaveBeenCalledTimes(2)
            expect(callOptions(mocks.request.mock.calls[1]).idempotencyKey).toBe(originalKey)
            expect(callOptions(mocks.request.mock.calls[1]).body).toEqual(deposit)

            act(() => {
                result.current.clear()
            })
            expect(result.current.status).toBe('unknown')

            await act(async () => {
                await result.current.retry()
            })

            expect(result.current.status).toBe('unknown')
            expect(result.current.message).toBe(unknownResult)
            expect(mocks.request).toHaveBeenCalledTimes(3)
            expect(callOptions(mocks.request.mock.calls[2]).idempotencyKey).toBe(originalKey)
            expect(callOptions(mocks.request.mock.calls[2]).body).toEqual(deposit)

            await act(async () => {
                await result.current.retry()
            })

            expect(mocks.request).toHaveBeenCalledTimes(4)
            expect(callOptions(mocks.request.mock.calls[3]).idempotencyKey).toBe(originalKey)
            expect(callOptions(mocks.request.mock.calls[3]).body).toEqual(deposit)
            expect(result.current.status).toBe('success')
            expect(result.current.message).toBe('Пополнение выполнено')
        },
    )

    it('ends a retry with a confirmed TRANSFER_REJECTED after earlier retry failures', async () => {
        mocks.request
            .mockRejectedValueOnce(new ApiError(500, 'COMMIT_UNKNOWN', 'unknown'))
            .mockRejectedValueOnce(new ApiError(429, 'RATE_LIMITED', 'slow down'))
            .mockRejectedValueOnce(new ApiError(403, 'FORBIDDEN', 'forbidden'))
            .mockRejectedValueOnce(new ApiError(422, 'TRANSFER_REJECTED', 'rejected'))
            .mockResolvedValueOnce(transfer)
        const { client, Wrapper } = setup()
        const invalidate = vi.spyOn(client, 'invalidateQueries')
        const { result } = renderHook(() => useTransfer(), { wrapper: Wrapper })

        await act(async () => {
            await result.current.submit(deposit)
        })
        const originalKey = callOptions(mocks.request.mock.calls[0]).idempotencyKey

        for (let attempt = 2; attempt <= 3; attempt += 1) {
            await act(async () => {
                await result.current.retry()
            })
            expect(result.current.status).toBe('unknown')
            expect(callOptions(mocks.request.mock.calls[attempt - 1]).idempotencyKey).toBe(
                originalKey,
            )
            expect(callOptions(mocks.request.mock.calls[attempt - 1]).body).toEqual(deposit)
        }

        await act(async () => {
            await result.current.retry()
        })

        expect(result.current.status).toBe('error')
        expect(result.current.message).toBe('Сервер отклонил перевод')
        expect(mocks.request).toHaveBeenCalledTimes(4)
        expect(callOptions(mocks.request.mock.calls[3]).idempotencyKey).toBe(originalKey)
        expect(callOptions(mocks.request.mock.calls[3]).body).toEqual(deposit)
        await waitFor(() => {
            expect(invalidate).toHaveBeenCalledWith({ queryKey: ['transfers'] })
        })

        await act(async () => {
            await result.current.retry()
        })
        expect(mocks.request).toHaveBeenCalledTimes(4)

        await act(async () => {
            await result.current.submit(withdrawal)
        })
        expect(mocks.request).toHaveBeenCalledTimes(5)
        expect(callOptions(mocks.request.mock.calls[4]).idempotencyKey).not.toBe(originalKey)
    })

    it.each([
        {
            error: new ApiError(401, 'INVALID_TOKEN', 'expired'),
            message: 'Сессия истекла. Обновите страницу.',
        },
        {
            error: new ApiError(403, 'FORBIDDEN', 'forbidden'),
            message: 'Сервер отклонил перевод',
        },
        {
            error: new ApiError(429, 'RATE_LIMITED', 'slow down'),
            message: 'Сервер отклонил перевод',
        },
    ])(
        'treats an initial $error.code refusal as a definite rejection',
        async ({ error, message }) => {
            mocks.request.mockRejectedValueOnce(error)
            const { Wrapper } = setup()
            const { result } = renderHook(() => useTransfer(), { wrapper: Wrapper })

            await act(async () => {
                await result.current.submit(deposit)
            })

            expect(result.current.status).toBe('error')
            expect(result.current.message).toBe(message)

            await act(async () => {
                await result.current.retry()
            })
            expect(mocks.request).toHaveBeenCalledTimes(1)
        },
    )

    it('clear resets only a final status and never pending', async () => {
        const pending = deferred<typeof transfer>()
        mocks.request.mockReturnValueOnce(pending.promise)
        const { Wrapper } = setup()
        const { result } = renderHook(() => useTransfer(), { wrapper: Wrapper })

        let request!: Promise<void>
        act(() => {
            request = result.current.submit(deposit)
        })

        act(() => {
            result.current.clear()
        })
        expect(result.current.status).toBe('pending')

        await act(async () => {
            pending.resolve(transfer)
            await request
        })
        expect(result.current.status).toBe('success')

        act(() => {
            result.current.clear()
        })
        expect(result.current.status).toBe('idle')
        expect(result.current.message).toBe('')
    })

    it('clear resets an error status but keeps the retry snapshot after unknown', async () => {
        mocks.request
            .mockRejectedValueOnce(new ApiError(422, 'TRANSFER_REJECTED', 'rejected'))
            .mockRejectedValueOnce(new ApiError(500, 'COMMIT_UNKNOWN', 'unknown'))
            .mockResolvedValueOnce(transfer)
        const { Wrapper } = setup()
        const { result } = renderHook(() => useTransfer(), { wrapper: Wrapper })

        await act(async () => {
            await result.current.submit(deposit)
        })
        expect(result.current.status).toBe('error')

        act(() => {
            result.current.clear()
        })
        expect(result.current.status).toBe('idle')
        expect(result.current.message).toBe('')

        await act(async () => {
            await result.current.submit(withdrawal)
        })
        expect(result.current.status).toBe('unknown')

        act(() => {
            result.current.clear()
        })
        expect(result.current.status).toBe('unknown')

        await act(async () => {
            await result.current.retry()
        })
        expect(mocks.request).toHaveBeenCalledTimes(3)
        expect(callOptions(mocks.request.mock.calls[2]).body).toEqual(withdrawal)
        expect(callOptions(mocks.request.mock.calls[2]).idempotencyKey).toBe(
            callOptions(mocks.request.mock.calls[1]).idempotencyKey,
        )
        expect(result.current.status).toBe('success')
        expect(result.current.message).toBe('Вывод выполнен')
    })

    it('does not transfer an unknown operation or late result across users', async () => {
        mocks.request.mockRejectedValueOnce(new ApiError(500, 'COMMIT_UNKNOWN', 'unknown'))
        const nextRequest = vi.fn<RequestFn>()
        const { Wrapper } = setup()
        const { result, rerender } = renderHook(() => useTransfer(), { wrapper: Wrapper })

        await act(async () => {
            await result.current.submit(deposit)
        })
        expect(result.current.status).toBe('unknown')

        act(() => {
            mocks.user = { id: '2' }
            mocks.active = nextRequest
            rerender()
        })

        expect(result.current.status).toBe('idle')
        expect(result.current.message).toBe('')

        await act(async () => {
            await result.current.retry()
        })
        expect(nextRequest).not.toHaveBeenCalled()
        expect(mocks.request).toHaveBeenCalledTimes(1)

        nextRequest.mockResolvedValueOnce(transfer)
        await act(async () => {
            await result.current.submit(withdrawal)
        })
        expect(nextRequest).toHaveBeenCalledTimes(1)
        expect(callOptions(nextRequest.mock.calls[0]).idempotencyKey).not.toBe(
            callOptions(mocks.request.mock.calls[0]).idempotencyKey,
        )
    })

    it('ignores a late result of the previous user after the session changes', async () => {
        const pending = deferred<typeof transfer>()
        mocks.request.mockReturnValueOnce(pending.promise)
        const nextRequest = vi.fn<RequestFn>()
        const { Wrapper } = setup()
        const { result, rerender } = renderHook(() => useTransfer(), { wrapper: Wrapper })

        let request!: Promise<void>
        act(() => {
            request = result.current.submit(deposit)
        })

        act(() => {
            mocks.user = { id: '2' }
            mocks.active = nextRequest
            rerender()
        })
        expect(result.current.status).toBe('idle')

        await act(async () => {
            pending.resolve(transfer)
            await request
        })

        expect(result.current.status).toBe('idle')
        expect(nextRequest).not.toHaveBeenCalled()
    })
})
