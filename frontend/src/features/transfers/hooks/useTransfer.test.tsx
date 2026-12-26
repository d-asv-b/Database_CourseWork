// @vitest-environment jsdom
import { StrictMode, type ReactNode } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { accountsKeys } from '@/features/accounts/hooks/queries'
import { marketKeys } from '@/features/market/hooks/queries'
import { ApiError } from '@/shared/api/error'
import { attemptStorageKey, storageConflictMessage, storageDeleteMessage } from '../recovery'
import type { TransferBody } from '../types'
import { useTransferHistory } from './queries'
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
const firstKey = '00000000-0000-4000-8000-000000000001'
const secondKey = '00000000-0000-4000-8000-000000000002'

const unknownResult = 'Результат перевода неизвестен. Повторите операцию с тем же ключом.'
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

interface TransferResult {
    id: string
    account_id: string
    asset_id: string
    amount: string
    direction: 'DEPOSIT' | 'WITHDRAW'
    request_key: string
    status: 'COMPLETED' | 'REJECTED'
    created_at: string
    completed_at: string | null
}

function completed(
    key: string,
    body: TransferBody,
    overrides: Partial<TransferResult> = {},
): TransferResult {
    return {
        id: '7',
        account_id: '3',
        asset_id: body.asset_id,
        amount: body.amount,
        direction: body.direction,
        request_key: key,
        status: 'COMPLETED',
        created_at: '2026-01-02T03:04:05Z',
        completed_at: '2026-01-02T03:04:06Z',
        ...overrides,
    }
}

function optionsOf(call: unknown) {
    return (call as [string, string, { idempotencyKey: string; body: TransferBody }])[2]
}

const successImplementation: RequestFn = async (_method, _endpoint, options) => {
    const { idempotencyKey, body } = options as { idempotencyKey: string; body: TransferBody }
    return completed(idempotencyKey, body)
}

function succeed() {
    mocks.request.mockImplementation(successImplementation)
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

function setup(strict = false) {
    const client = new QueryClient({
        defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    })

    function Wrapper({ children }: { children: ReactNode }) {
        const content = <QueryClientProvider client={client}>{children}</QueryClientProvider>
        return strict ? <StrictMode>{content}</StrictMode> : content
    }

    return { client, Wrapper }
}

function storedRecord(userId = '1') {
    const raw = sessionStorage.getItem(attemptStorageKey(userId))
    return raw === null ? null : (JSON.parse(raw) as Record<string, unknown>)
}

function seedAttempt(userId: string, key: string, body: TransferBody) {
    sessionStorage.setItem(attemptStorageKey(userId), JSON.stringify({ owner: userId, key, body }))
}

beforeEach(() => {
    mocks.request.mockReset()
    mocks.active = mocks.request
    mocks.user = { id: '1' }
    sessionStorage.clear()
})

afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
    sessionStorage.clear()
})

describe('useTransfer', () => {
    it('cancels an in-flight first history request before invalidating it after success', async () => {
        const firstPage = deferred<{ items: TransferResult[]; next_before: string | null }>()
        const stale = completed(firstKey, deposit, { id: '1' })
        const fresh = completed(secondKey, deposit, { id: '2' })
        let historyCalls = 0
        mocks.request.mockImplementation(async (method, endpoint, options) => {
            if (method === 'GET' && endpoint === '/transfers') {
                historyCalls += 1
                if (historyCalls === 1) {
                    return firstPage.promise
                }
                return { items: [fresh], next_before: null }
            }
            const { idempotencyKey, body } = options as {
                idempotencyKey: string
                body: TransferBody
            }
            return completed(idempotencyKey, body)
        })
        const { Wrapper } = setup()
        const { result } = renderHook(
            () => ({ transfer: useTransfer(), history: useTransferHistory() }),
            { wrapper: Wrapper },
        )

        await waitFor(() => expect(mocks.request).toHaveBeenCalledTimes(1))
        expect(result.current.history.items).toEqual([])
        expect(result.current.history.isFetching).toBe(true)

        await act(async () => {
            await result.current.transfer.submit(deposit)
        })
        expect(result.current.transfer.status).toBe('success')

        await waitFor(() => expect(historyCalls).toBe(2))
        await waitFor(() =>
            expect(result.current.history.items.map((item) => item.id)).toEqual(['2']),
        )

        await act(async () => {
            firstPage.resolve({ items: [stale], next_before: null })
            await firstPage.promise
        })
        expect(result.current.history.items.map((item) => item.id)).toEqual(['2'])
    })

    it('saves the attempt before the first send and clears it after a confirmed success', async () => {
        const seen: unknown[] = []
        mocks.request.mockImplementation(async (_method, _endpoint, options) => {
            const { idempotencyKey, body } = options as {
                idempotencyKey: string
                body: TransferBody
            }
            seen.push(storedRecord())
            return completed(idempotencyKey, body)
        })
        const { client, Wrapper } = setup()
        const invalidate = vi.spyOn(client, 'invalidateQueries')
        const { result } = renderHook(() => useTransfer(), { wrapper: Wrapper })

        expect(result.current.status).toBe('idle')
        expect(result.current.message).toBe('')
        expect(result.current.restored).toBeNull()
        expect(result.current.storageError).toBe('')

        await act(async () => {
            await result.current.submit(deposit)
        })

        expect(result.current.status).toBe('success')
        expect(result.current.message).toBe('Пополнение выполнено')
        expect(result.current.restored).toBeNull()
        expect(result.current.storageError).toBe('')
        expect(mocks.request).toHaveBeenCalledTimes(1)
        expect(seen).toEqual([{ owner: '1', key: expect.stringMatching(uuid), body: deposit }])

        const options = optionsOf(mocks.request.mock.calls[0])
        expect(options.idempotencyKey).toMatch(uuid)
        expect(options.body).toEqual(deposit)
        expect(storedRecord()).toBeNull()

        await waitFor(() => {
            expect(invalidate).toHaveBeenCalledWith({ queryKey: accountsKeys.all })
            expect(invalidate).toHaveBeenCalledWith({ queryKey: ['transfers'] })
        })
        expect(invalidate).not.toHaveBeenCalledWith({ queryKey: marketKeys.assets() })
    })

    it('blocks synchronous double submit and retry while the operation is pending', async () => {
        const pending = deferred<TransferResult>()
        mocks.request.mockReturnValueOnce(pending.promise)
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
        const key = optionsOf(mocks.request.mock.calls[0]).idempotencyKey
        expect(storedRecord()).toEqual({ owner: '1', key, body: deposit })

        await act(async () => {
            pending.resolve(completed(key, deposit))
            await Promise.all([first, second, retry])
        })

        expect(mocks.request).toHaveBeenCalledTimes(1)
        expect(result.current.status).toBe('success')
        expect(storedRecord()).toBeNull()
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
        'treats $error.code as a confirmed rejection and clears the stored operation',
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
            expect(result.current.restored).toBeNull()
            expect(result.current.storageError).toBe('')
            expect(mocks.request).toHaveBeenCalledTimes(1)
            expect(storedRecord()).toBeNull()
            await waitFor(() => {
                expect(invalidate).toHaveBeenCalledWith({ queryKey: accountsKeys.all })
                expect(invalidate).toHaveBeenCalledWith({ queryKey: ['transfers'] })
            })

            await act(async () => {
                await result.current.retry()
            })
            expect(mocks.request).toHaveBeenCalledTimes(1)

            succeed()
            await act(async () => {
                await result.current.submit(deposit)
            })

            expect(mocks.request).toHaveBeenCalledTimes(2)
            const firstKeyUsed = optionsOf(mocks.request.mock.calls[0]).idempotencyKey
            const secondKeyUsed = optionsOf(mocks.request.mock.calls[1]).idempotencyKey
            expect(firstKeyUsed).toMatch(uuid)
            expect(secondKeyUsed).toMatch(uuid)
            expect(secondKeyUsed).not.toBe(firstKeyUsed)
            expect(storedRecord()).toBeNull()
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
    ])('marks %s as unknown and keeps the saved attempt', async (_name, error) => {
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
        expect(result.current.restored).toBeNull()
        expect(result.current.storageError).toBe('')
        expect(mocks.request).toHaveBeenCalledTimes(1)
        const key = optionsOf(mocks.request.mock.calls[0]).idempotencyKey
        expect(storedRecord()).toEqual({ owner: '1', key, body: deposit })
        expect(invalidate).not.toHaveBeenCalled()

        act(() => {
            result.current.clear()
        })
        expect(result.current.status).toBe('unknown')
        expect(result.current.message).toBe(unknownResult)
        expect(storedRecord()).toEqual({ owner: '1', key, body: deposit })
    })

    it('retries manually with the same key and an immutable body snapshot', async () => {
        mocks.request.mockRejectedValueOnce(new ApiError(500, 'COMMIT_UNKNOWN', 'unknown'))
        succeed()
        const { Wrapper } = setup()
        const { result } = renderHook(() => useTransfer(), { wrapper: Wrapper })
        const body: TransferBody = { ...deposit }

        await act(async () => {
            await result.current.submit(body)
        })

        expect(result.current.status).toBe('unknown')
        const originalKey = optionsOf(mocks.request.mock.calls[0]).idempotencyKey

        body.amount = '999'
        await act(async () => {
            await result.current.submit(withdrawal)
        })
        expect(mocks.request).toHaveBeenCalledTimes(1)

        await act(async () => {
            await result.current.retry()
        })

        expect(mocks.request).toHaveBeenCalledTimes(2)
        const retryOptions = optionsOf(mocks.request.mock.calls[1])
        expect(retryOptions.idempotencyKey).toBe(originalKey)
        expect(retryOptions.body).toEqual(deposit)
        expect(result.current.status).toBe('success')
        expect(result.current.message).toBe('Пополнение выполнено')
        expect(storedRecord()).toBeNull()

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
        'keeps the unknown outcome and storage when a retry is refused with $code',
        async (retryError) => {
            mocks.request
                .mockRejectedValueOnce(new ApiError(500, 'COMMIT_UNKNOWN', 'unknown'))
                .mockRejectedValueOnce(retryError)
                .mockRejectedValueOnce(retryError)
            succeed()
            const { Wrapper } = setup()
            const { result } = renderHook(() => useTransfer(), { wrapper: Wrapper })

            await act(async () => {
                await result.current.submit(deposit)
            })

            expect(result.current.status).toBe('unknown')
            const originalKey = optionsOf(mocks.request.mock.calls[0]).idempotencyKey

            await act(async () => {
                await result.current.submit(withdrawal)
                await result.current.retry()
            })

            expect(result.current.status).toBe('unknown')
            expect(result.current.message).toBe(unknownResult)
            expect(result.current.message.toLowerCase()).not.toContain('обновите страницу')
            expect(result.current.message.toLowerCase()).not.toContain('перезагруз')
            expect(result.current.storageError).toBe('')
            expect(mocks.request).toHaveBeenCalledTimes(2)
            expect(optionsOf(mocks.request.mock.calls[1]).idempotencyKey).toBe(originalKey)
            expect(optionsOf(mocks.request.mock.calls[1]).body).toEqual(deposit)
            expect(storedRecord()).toEqual({ owner: '1', key: originalKey, body: deposit })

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
            expect(optionsOf(mocks.request.mock.calls[2]).idempotencyKey).toBe(originalKey)
            expect(optionsOf(mocks.request.mock.calls[2]).body).toEqual(deposit)
            expect(storedRecord()).toEqual({ owner: '1', key: originalKey, body: deposit })

            await act(async () => {
                await result.current.retry()
            })

            expect(mocks.request).toHaveBeenCalledTimes(4)
            expect(optionsOf(mocks.request.mock.calls[3]).idempotencyKey).toBe(originalKey)
            expect(optionsOf(mocks.request.mock.calls[3]).body).toEqual(deposit)
            expect(result.current.status).toBe('success')
            expect(result.current.message).toBe('Пополнение выполнено')
            expect(storedRecord()).toBeNull()
        },
    )

    it('ends a retry with a confirmed TRANSFER_REJECTED after earlier retry failures', async () => {
        mocks.request
            .mockRejectedValueOnce(new ApiError(500, 'COMMIT_UNKNOWN', 'unknown'))
            .mockRejectedValueOnce(new ApiError(429, 'RATE_LIMITED', 'slow down'))
            .mockRejectedValueOnce(new ApiError(403, 'FORBIDDEN', 'forbidden'))
            .mockRejectedValueOnce(new ApiError(422, 'TRANSFER_REJECTED', 'rejected'))
        succeed()
        const { client, Wrapper } = setup()
        const invalidate = vi.spyOn(client, 'invalidateQueries')
        const { result } = renderHook(() => useTransfer(), { wrapper: Wrapper })

        await act(async () => {
            await result.current.submit(deposit)
        })
        const originalKey = optionsOf(mocks.request.mock.calls[0]).idempotencyKey

        for (let attempt = 2; attempt <= 3; attempt += 1) {
            await act(async () => {
                await result.current.retry()
            })
            expect(result.current.status).toBe('unknown')
            expect(optionsOf(mocks.request.mock.calls[attempt - 1]).idempotencyKey).toBe(
                originalKey,
            )
            expect(optionsOf(mocks.request.mock.calls[attempt - 1]).body).toEqual(deposit)
            expect(storedRecord()).toEqual({ owner: '1', key: originalKey, body: deposit })
        }

        await act(async () => {
            await result.current.retry()
        })

        expect(result.current.status).toBe('error')
        expect(result.current.message).toBe('Сервер отклонил перевод')
        expect(result.current.storageError).toBe('')
        expect(mocks.request).toHaveBeenCalledTimes(4)
        expect(optionsOf(mocks.request.mock.calls[3]).idempotencyKey).toBe(originalKey)
        expect(optionsOf(mocks.request.mock.calls[3]).body).toEqual(deposit)
        expect(storedRecord()).toBeNull()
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
        expect(optionsOf(mocks.request.mock.calls[4]).idempotencyKey).not.toBe(originalKey)
        expect(storedRecord()).toBeNull()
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
            expect(result.current.storageError).toBe('')
            expect(storedRecord()).toBeNull()

            await act(async () => {
                await result.current.retry()
            })
            expect(mocks.request).toHaveBeenCalledTimes(1)
        },
    )

    it('clear resets only a final status and never pending', async () => {
        const pending = deferred<TransferResult>()
        mocks.request.mockReturnValueOnce(pending.promise)
        const { Wrapper } = setup()
        const { result } = renderHook(() => useTransfer(), { wrapper: Wrapper })

        let request!: Promise<void>
        act(() => {
            request = result.current.submit(deposit)
        })
        await waitFor(() => expect(mocks.request).toHaveBeenCalledTimes(1))

        act(() => {
            result.current.clear()
        })
        expect(result.current.status).toBe('pending')

        const key = optionsOf(mocks.request.mock.calls[0]).idempotencyKey
        await act(async () => {
            pending.resolve(completed(key, deposit))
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
        succeed()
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
        expect(optionsOf(mocks.request.mock.calls[2]).body).toEqual(withdrawal)
        expect(optionsOf(mocks.request.mock.calls[2]).idempotencyKey).toBe(
            optionsOf(mocks.request.mock.calls[1]).idempotencyKey,
        )
        expect(result.current.status).toBe('success')
        expect(result.current.message).toBe('Вывод выполнен')
        expect(storedRecord()).toBeNull()
    })

    it('restores a stored attempt as unknown on mount without sending it', async () => {
        seedAttempt('1', firstKey, withdrawal)
        const { Wrapper } = setup()
        const { result } = renderHook(() => useTransfer(), { wrapper: Wrapper })

        expect(result.current.status).toBe('unknown')
        expect(result.current.message).toBe(unknownResult)
        expect(result.current.restored).toEqual({ key: firstKey, body: withdrawal })
        expect(result.current.storageError).toBe('')
        expect(mocks.request).not.toHaveBeenCalled()
        expect(storedRecord()).toEqual({ owner: '1', key: firstKey, body: withdrawal })

        await act(async () => {
            await result.current.submit(deposit)
        })
        expect(mocks.request).not.toHaveBeenCalled()

        const pending = deferred<TransferResult>()
        mocks.request.mockReturnValueOnce(pending.promise)
        let retry!: Promise<void>
        act(() => {
            retry = result.current.retry()
        })
        await waitFor(() => expect(mocks.request).toHaveBeenCalledTimes(1))
        expect(result.current.status).toBe('pending')
        expect(result.current.restored).toEqual({ key: firstKey, body: withdrawal })
        expect(storedRecord()).toEqual({ owner: '1', key: firstKey, body: withdrawal })

        await act(async () => {
            pending.resolve(completed(firstKey, withdrawal))
            await retry
        })
        expect(mocks.request).toHaveBeenCalledTimes(1)
        expect(optionsOf(mocks.request.mock.calls[0]).idempotencyKey).toBe(firstKey)
        expect(optionsOf(mocks.request.mock.calls[0]).body).toEqual(withdrawal)
        expect(result.current.status).toBe('success')
        expect(result.current.message).toBe('Вывод выполнен')
        expect(result.current.restored).toBeNull()
        expect(storedRecord()).toBeNull()
    })

    it('restores the saved attempt again on remount and ignores a late old response', async () => {
        const pending = deferred<TransferResult>()
        mocks.request.mockReturnValueOnce(pending.promise)
        const { Wrapper } = setup()
        const first = renderHook(() => useTransfer(), { wrapper: Wrapper })

        let request!: Promise<void>
        act(() => {
            request = first.result.current.submit(deposit)
        })
        await waitFor(() => expect(mocks.request).toHaveBeenCalledTimes(1))
        const key = optionsOf(mocks.request.mock.calls[0]).idempotencyKey

        first.unmount()
        pending.resolve(completed(key, deposit))
        await act(async () => {
            await request
        })
        expect(storedRecord()).toEqual({ owner: '1', key, body: deposit })

        succeed()
        const second = renderHook(() => useTransfer(), { wrapper: Wrapper })
        expect(second.result.current.status).toBe('unknown')
        expect(second.result.current.restored).toEqual({ key, body: deposit })
        expect(mocks.request).toHaveBeenCalledTimes(1)

        await act(async () => {
            await second.result.current.retry()
        })
        expect(mocks.request).toHaveBeenCalledTimes(2)
        expect(optionsOf(mocks.request.mock.calls[1]).idempotencyKey).toBe(key)
        expect(optionsOf(mocks.request.mock.calls[1]).body).toEqual(deposit)
        expect(second.result.current.status).toBe('success')
        expect(storedRecord()).toBeNull()
    })

    it('restores a stored attempt once under StrictMode without auto sending', async () => {
        seedAttempt('1', firstKey, deposit)
        const { Wrapper } = setup(true)
        const { result } = renderHook(() => useTransfer(), { wrapper: Wrapper })

        expect(result.current.status).toBe('unknown')
        expect(result.current.restored).toEqual({ key: firstKey, body: deposit })
        expect(result.current.storageError).toBe('')
        expect(mocks.request).not.toHaveBeenCalled()
        expect(storedRecord()).toEqual({ owner: '1', key: firstKey, body: deposit })

        succeed()
        await act(async () => {
            await result.current.retry()
        })
        expect(mocks.request).toHaveBeenCalledTimes(1)
        expect(optionsOf(mocks.request.mock.calls[0]).idempotencyKey).toBe(firstKey)
        expect(optionsOf(mocks.request.mock.calls[0]).body).toEqual(deposit)
        expect(result.current.status).toBe('success')
        expect(storedRecord()).toBeNull()
    })

    it('restores the snapshot of the new user and never transfers another user attempt', async () => {
        seedAttempt('1', firstKey, deposit)
        seedAttempt('2', secondKey, withdrawal)
        const nextRequest = vi.fn<RequestFn>()
        nextRequest.mockImplementation(successImplementation)
        const { Wrapper } = setup()
        const { result, rerender } = renderHook(() => useTransfer(), { wrapper: Wrapper })

        expect(result.current.restored).toEqual({ key: firstKey, body: deposit })

        act(() => {
            mocks.user = { id: '2' }
            mocks.active = nextRequest
            rerender()
        })

        expect(result.current.status).toBe('unknown')
        expect(result.current.restored).toEqual({ key: secondKey, body: withdrawal })
        expect(result.current.storageError).toBe('')
        expect(mocks.request).not.toHaveBeenCalled()

        await act(async () => {
            await result.current.retry()
        })
        expect(nextRequest).toHaveBeenCalledTimes(1)
        expect(optionsOf(nextRequest.mock.calls[0]).idempotencyKey).toBe(secondKey)
        expect(optionsOf(nextRequest.mock.calls[0]).body).toEqual(withdrawal)
        expect(storedRecord('2')).toBeNull()
        expect(storedRecord('1')).toEqual({ owner: '1', key: firstKey, body: deposit })
    })

    it('does not transfer an unknown operation or late result across users', async () => {
        mocks.request.mockRejectedValueOnce(new ApiError(500, 'COMMIT_UNKNOWN', 'unknown'))
        const nextRequest = vi.fn<RequestFn>()
        nextRequest.mockImplementation(successImplementation)
        const { Wrapper } = setup()
        const { result, rerender } = renderHook(() => useTransfer(), { wrapper: Wrapper })

        await act(async () => {
            await result.current.submit(deposit)
        })
        expect(result.current.status).toBe('unknown')
        const originalKey = optionsOf(mocks.request.mock.calls[0]).idempotencyKey
        expect(storedRecord('1')).toEqual({ owner: '1', key: originalKey, body: deposit })

        act(() => {
            mocks.user = { id: '2' }
            mocks.active = nextRequest
            rerender()
        })

        expect(result.current.status).toBe('idle')
        expect(result.current.message).toBe('')
        expect(result.current.restored).toBeNull()
        expect(result.current.storageError).toBe('')

        await act(async () => {
            await result.current.retry()
        })
        expect(nextRequest).not.toHaveBeenCalled()
        expect(mocks.request).toHaveBeenCalledTimes(1)
        expect(storedRecord('1')).toEqual({ owner: '1', key: originalKey, body: deposit })
        expect(storedRecord('2')).toBeNull()

        await act(async () => {
            await result.current.submit(withdrawal)
        })
        expect(nextRequest).toHaveBeenCalledTimes(1)
        expect(optionsOf(nextRequest.mock.calls[0]).idempotencyKey).not.toBe(originalKey)
        expect(storedRecord('2')).toBeNull()
    })

    it('ignores a late result of the previous user after the session changes', async () => {
        const pending = deferred<TransferResult>()
        mocks.request.mockReturnValueOnce(pending.promise)
        const nextRequest = vi.fn<RequestFn>()
        const { Wrapper } = setup()
        const { result, rerender } = renderHook(() => useTransfer(), { wrapper: Wrapper })

        let request!: Promise<void>
        act(() => {
            request = result.current.submit(deposit)
        })
        await waitFor(() => expect(mocks.request).toHaveBeenCalledTimes(1))
        const key = optionsOf(mocks.request.mock.calls[0]).idempotencyKey

        act(() => {
            mocks.user = { id: '2' }
            mocks.active = nextRequest
            rerender()
        })
        expect(result.current.status).toBe('idle')

        await act(async () => {
            pending.resolve(completed(key, deposit))
            await request
        })

        expect(result.current.status).toBe('idle')
        expect(nextRequest).not.toHaveBeenCalled()
        expect(storedRecord('1')).toEqual({ owner: '1', key, body: deposit })
        expect(storedRecord('2')).toBeNull()
    })

    it('re-reads storage and uses the new client when request changes mid-flight', async () => {
        const pending = deferred<TransferResult>()
        mocks.request.mockReturnValueOnce(pending.promise)
        const nextRequest = vi.fn<RequestFn>()
        nextRequest.mockImplementation(successImplementation)
        const { Wrapper } = setup()
        const { result, rerender } = renderHook(() => useTransfer(), { wrapper: Wrapper })

        let request!: Promise<void>
        act(() => {
            request = result.current.submit(deposit)
        })
        await waitFor(() => expect(mocks.request).toHaveBeenCalledTimes(1))
        const key = optionsOf(mocks.request.mock.calls[0]).idempotencyKey

        act(() => {
            mocks.active = nextRequest
            rerender()
        })
        expect(result.current.status).toBe('unknown')
        expect(result.current.restored).toEqual({ key, body: deposit })
        expect(result.current.storageError).toBe('')

        await act(async () => {
            pending.resolve(completed(key, deposit))
            await request
        })
        expect(result.current.status).toBe('unknown')
        expect(storedRecord()).toEqual({ owner: '1', key, body: deposit })

        await act(async () => {
            await result.current.retry()
        })
        expect(nextRequest).toHaveBeenCalledTimes(1)
        expect(optionsOf(nextRequest.mock.calls[0]).idempotencyKey).toBe(key)
        expect(optionsOf(nextRequest.mock.calls[0]).body).toEqual(deposit)
        expect(result.current.status).toBe('success')
        expect(storedRecord()).toBeNull()
    })

    it.each([
        ['broken json', '{'],
        [
            'extra token field',
            JSON.stringify({
                owner: '1',
                key: '00000000-0000-4000-8000-000000000001',
                body: { asset_id: '1', direction: 'DEPOSIT', amount: '1' },
                token: 'secret',
            }),
        ],
        [
            'another owner snapshot',
            JSON.stringify({
                owner: '2',
                key: '00000000-0000-4000-8000-000000000001',
                body: { asset_id: '1', direction: 'DEPOSIT', amount: '1' },
            }),
        ],
    ])(
        'blocks new transfers on %s without deleting it and recovers after recheck',
        async (_name, raw) => {
            sessionStorage.setItem(attemptStorageKey('1'), raw)
            const { Wrapper } = setup()
            const { result } = renderHook(() => useTransfer(), { wrapper: Wrapper })

            expect(result.current.status).toBe('unknown')
            expect(result.current.restored).toBeNull()
            expect(result.current.storageError).not.toBe('')
            expect(result.current.storageError).toContain('историю')
            expect(result.current.storageError).toContain('администратору')
            expect(sessionStorage.getItem(attemptStorageKey('1'))).toBe(raw)
            expect(mocks.request).not.toHaveBeenCalled()

            await act(async () => {
                await result.current.submit(deposit)
                await result.current.retry()
            })
            expect(mocks.request).not.toHaveBeenCalled()
            expect(sessionStorage.getItem(attemptStorageKey('1'))).toBe(raw)

            act(() => {
                result.current.recheckStorage()
            })
            expect(result.current.storageError).not.toBe('')
            expect(sessionStorage.getItem(attemptStorageKey('1'))).toBe(raw)

            sessionStorage.removeItem(attemptStorageKey('1'))
            act(() => {
                result.current.recheckStorage()
            })
            expect(result.current.status).toBe('idle')
            expect(result.current.message).toBe('')
            expect(result.current.restored).toBeNull()
            expect(result.current.storageError).toBe('')

            succeed()
            await act(async () => {
                await result.current.submit(deposit)
            })
            expect(mocks.request).toHaveBeenCalledTimes(1)
            expect(result.current.status).toBe('success')
            expect(storedRecord()).toBeNull()
        },
    )

    it('blocks new transfers when storage cannot be read and rechecks after the error', async () => {
        const getItem = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
            throw new DOMException('denied', 'SecurityError')
        })
        const { Wrapper } = setup()
        const { result } = renderHook(() => useTransfer(), { wrapper: Wrapper })

        expect(result.current.status).toBe('unknown')
        expect(result.current.restored).toBeNull()
        expect(result.current.storageError).toContain('историю')
        expect(result.current.storageError).toContain('администратору')

        await act(async () => {
            await result.current.submit(deposit)
            await result.current.retry()
        })
        expect(mocks.request).not.toHaveBeenCalled()

        getItem.mockRestore()
        act(() => {
            result.current.recheckStorage()
        })
        expect(result.current.status).toBe('idle')
        expect(result.current.message).toBe('')
        expect(result.current.storageError).toBe('')

        succeed()
        await act(async () => {
            await result.current.submit(deposit)
        })
        expect(mocks.request).toHaveBeenCalledTimes(1)
        expect(result.current.status).toBe('success')
    })

    it('does not send when storage cannot be written and recovers after recheck', async () => {
        const setItem = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
            throw new DOMException('quota', 'QuotaExceededError')
        })
        const { Wrapper } = setup()
        const { result } = renderHook(() => useTransfer(), { wrapper: Wrapper })

        await act(async () => {
            await result.current.submit(deposit)
        })

        expect(result.current.status).toBe('error')
        expect(result.current.restored).toBeNull()
        expect(result.current.storageError).not.toBe('')
        expect(result.current.storageError).toContain('историю')
        expect(result.current.storageError).toContain('администратору')
        expect(result.current.message).toBe(result.current.storageError)
        expect(mocks.request).not.toHaveBeenCalled()
        expect(sessionStorage.getItem(attemptStorageKey('1'))).toBeNull()

        await act(async () => {
            await result.current.submit(deposit)
            await result.current.retry()
        })
        expect(mocks.request).not.toHaveBeenCalled()

        setItem.mockRestore()
        act(() => {
            result.current.recheckStorage()
        })
        expect(result.current.status).toBe('idle')
        expect(result.current.message).toBe('')
        expect(result.current.storageError).toBe('')

        succeed()
        await act(async () => {
            await result.current.submit(deposit)
        })
        expect(mocks.request).toHaveBeenCalledTimes(1)
        expect(result.current.status).toBe('success')
        expect(storedRecord()).toBeNull()
    })

    it('does not send a new operation when storage becomes unreadable before saving', async () => {
        const { Wrapper } = setup()
        const { result } = renderHook(() => useTransfer(), { wrapper: Wrapper })
        const getItem = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
            throw new DOMException('denied', 'SecurityError')
        })

        await act(async () => {
            await result.current.submit(deposit)
        })

        expect(result.current.status).toBe('error')
        expect(result.current.storageError).not.toBe('')
        expect(mocks.request).not.toHaveBeenCalled()
        getItem.mockRestore()
    })

    it('does not overwrite a record written by another tab before saving', async () => {
        const { Wrapper } = setup()
        const { result } = renderHook(() => useTransfer(), { wrapper: Wrapper })
        expect(result.current.status).toBe('idle')

        // Запись появилась после первоначального чтения, но до новой отправки.
        sessionStorage.setItem(
            attemptStorageKey('1'),
            JSON.stringify({ owner: '1', key: secondKey, body: deposit }),
        )
        await act(async () => {
            await result.current.submit(withdrawal)
        })

        expect(mocks.request).not.toHaveBeenCalled()
        expect(result.current.status).toBe('unknown')
        expect(result.current.restored).toEqual({ key: secondKey, body: deposit })
        expect(result.current.storageError).toBe('')
        expect(storedRecord()).toEqual({ owner: '1', key: secondKey, body: deposit })
    })

    const invalidResults: [string, (key: string, body: TransferBody) => unknown][] = [
        ['wrong key', (_key, body) => completed(secondKey, body)],
        ['wrong amount', (key, body) => completed(key, body, { amount: '10.51' })],
        ['wrong asset', (key, body) => completed(key, body, { asset_id: '2' })],
        ['wrong direction', (key, body) => completed(key, body, { direction: 'WITHDRAW' })],
        [
            'rejected result',
            (key, body) => completed(key, body, { status: 'REJECTED', completed_at: null }),
        ],
        ['missing completion time', (key, body) => completed(key, body, { completed_at: null })],
        ['extra field', (key, body) => ({ ...completed(key, body), extra: '1' })],
        ['null result', () => null],
    ]

    it.each(invalidResults)(
        'does not treat a 201 with %s as success and retries the same attempt',
        async (_name, makeResult) => {
            mocks.request.mockImplementationOnce(async (_method, _endpoint, options) => {
                const { idempotencyKey, body } = options as {
                    idempotencyKey: string
                    body: TransferBody
                }
                return makeResult(idempotencyKey, body)
            })
            const { Wrapper } = setup()
            const { result } = renderHook(() => useTransfer(), { wrapper: Wrapper })

            await act(async () => {
                await result.current.submit(deposit)
            })

            expect(result.current.status).toBe('unknown')
            expect(result.current.message).toBe(unknownResult)
            expect(result.current.restored).toBeNull()
            expect(result.current.storageError).toBe('')
            expect(mocks.request).toHaveBeenCalledTimes(1)
            const key = optionsOf(mocks.request.mock.calls[0]).idempotencyKey
            expect(storedRecord()).toEqual({ owner: '1', key, body: deposit })

            succeed()
            await act(async () => {
                await result.current.retry()
            })

            expect(mocks.request).toHaveBeenCalledTimes(2)
            expect(optionsOf(mocks.request.mock.calls[1]).idempotencyKey).toBe(key)
            expect(optionsOf(mocks.request.mock.calls[1]).body).toEqual(deposit)
            expect(result.current.status).toBe('success')
            expect(storedRecord()).toBeNull()
        },
    )

    it('accepts a COMPLETED 201 with zero-padded asset and amount values', async () => {
        mocks.request.mockImplementationOnce(async (_method, _endpoint, options) => {
            const { idempotencyKey, body } = options as {
                idempotencyKey: string
                body: TransferBody
            }
            return completed(idempotencyKey, body, { asset_id: '0001', amount: '010.5000' })
        })
        const { Wrapper } = setup()
        const { result } = renderHook(() => useTransfer(), { wrapper: Wrapper })

        await act(async () => {
            await result.current.submit(deposit)
        })

        expect(result.current.status).toBe('success')
        expect(result.current.message).toBe('Пополнение выполнено')
        expect(result.current.storageError).toBe('')
        expect(storedRecord()).toBeNull()
    })

    it('handles a deletion failure after success without adopting the finished snapshot as unknown', async () => {
        succeed()
        const removeItem = vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(() => {
            throw new DOMException('denied', 'SecurityError')
        })
        const { Wrapper } = setup()
        const { result } = renderHook(() => useTransfer(), { wrapper: Wrapper })

        await act(async () => {
            await result.current.submit(deposit)
        })

        const key = optionsOf(mocks.request.mock.calls[0]).idempotencyKey
        expect(result.current.status).toBe('success')
        expect(result.current.message).toBe('Пополнение выполнено')
        expect(result.current.restored).toBeNull()
        expect(result.current.storageError).toBe(storageDeleteMessage)
        expect(storedRecord()).toEqual({ owner: '1', key, settled: true })

        await act(async () => {
            await result.current.retry()
            await result.current.submit(withdrawal)
        })
        expect(mocks.request).toHaveBeenCalledTimes(1)
        expect(storedRecord()).toEqual({ owner: '1', key, settled: true })

        act(() => {
            result.current.recheckStorage()
        })
        expect(result.current.status).toBe('success')
        expect(result.current.message).toBe('Пополнение выполнено')
        expect(result.current.restored).toBeNull()
        expect(result.current.storageError).toBe(storageDeleteMessage)
        expect(mocks.request).toHaveBeenCalledTimes(1)
        expect(storedRecord()).toEqual({ owner: '1', key, settled: true })

        removeItem.mockRestore()
        act(() => {
            result.current.recheckStorage()
        })
        expect(result.current.status).toBe('success')
        expect(result.current.message).toBe('Пополнение выполнено')
        expect(result.current.restored).toBeNull()
        expect(result.current.storageError).toBe('')
        expect(mocks.request).toHaveBeenCalledTimes(1)
        expect(storedRecord()).toBeNull()

        await act(async () => {
            await result.current.submit(withdrawal)
        })
        expect(mocks.request).toHaveBeenCalledTimes(2)
        expect(optionsOf(mocks.request.mock.calls[1]).idempotencyKey).not.toBe(key)
        expect(optionsOf(mocks.request.mock.calls[1]).body).toEqual(withdrawal)
        expect(result.current.status).toBe('success')
        expect(result.current.message).toBe('Вывод выполнен')
        expect(storedRecord()).toBeNull()
    })

    it('handles a deletion failure after a confirmed rejection without retrying the finished snapshot', async () => {
        mocks.request.mockRejectedValueOnce(new ApiError(422, 'TRANSFER_REJECTED', 'rejected'))
        succeed()
        const removeItem = vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(() => {
            throw new DOMException('denied', 'SecurityError')
        })
        const { Wrapper } = setup()
        const { result } = renderHook(() => useTransfer(), { wrapper: Wrapper })

        await act(async () => {
            await result.current.submit(deposit)
        })

        const key = optionsOf(mocks.request.mock.calls[0]).idempotencyKey
        expect(result.current.status).toBe('error')
        expect(result.current.message).toBe('Сервер отклонил перевод')
        expect(result.current.restored).toBeNull()
        expect(result.current.storageError).toBe(storageDeleteMessage)
        expect(storedRecord()).toEqual({ owner: '1', key, settled: true })

        await act(async () => {
            await result.current.retry()
            await result.current.submit(withdrawal)
        })
        expect(mocks.request).toHaveBeenCalledTimes(1)
        expect(storedRecord()).toEqual({ owner: '1', key, settled: true })

        act(() => {
            result.current.recheckStorage()
        })
        expect(result.current.status).toBe('error')
        expect(result.current.message).toBe('Сервер отклонил перевод')
        expect(result.current.restored).toBeNull()
        expect(result.current.storageError).toBe(storageDeleteMessage)
        expect(mocks.request).toHaveBeenCalledTimes(1)
        expect(storedRecord()).toEqual({ owner: '1', key, settled: true })

        removeItem.mockRestore()
        act(() => {
            result.current.recheckStorage()
        })
        expect(result.current.status).toBe('error')
        expect(result.current.message).toBe('Сервер отклонил перевод')
        expect(result.current.restored).toBeNull()
        expect(result.current.storageError).toBe('')
        expect(mocks.request).toHaveBeenCalledTimes(1)
        expect(storedRecord()).toBeNull()

        await act(async () => {
            await result.current.retry()
        })
        expect(mocks.request).toHaveBeenCalledTimes(1)

        await act(async () => {
            await result.current.submit(withdrawal)
        })
        expect(mocks.request).toHaveBeenCalledTimes(2)
        expect(optionsOf(mocks.request.mock.calls[1]).idempotencyKey).not.toBe(key)
        expect(optionsOf(mocks.request.mock.calls[1]).body).toEqual(withdrawal)
        expect(result.current.status).toBe('success')
        expect(result.current.message).toBe('Вывод выполнен')
        expect(storedRecord()).toBeNull()
    })

    it('keeps the finished status when request changes for the same owner after a delete failure', async () => {
        succeed()
        const removeItem = vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(() => {
            throw new DOMException('denied', 'SecurityError')
        })
        const { Wrapper } = setup()
        const { result, rerender } = renderHook(() => useTransfer(), { wrapper: Wrapper })

        await act(async () => {
            await result.current.submit(deposit)
        })
        const key = optionsOf(mocks.request.mock.calls[0]).idempotencyKey

        const nextRequest = vi.fn<RequestFn>()
        nextRequest.mockImplementation(successImplementation)
        act(() => {
            mocks.active = nextRequest
            rerender()
        })

        expect(result.current.status).toBe('success')
        expect(result.current.message).toBe('Пополнение выполнено')
        expect(result.current.restored).toBeNull()
        expect(result.current.storageError).toBe(storageDeleteMessage)
        expect(mocks.request).toHaveBeenCalledTimes(1)
        expect(nextRequest).not.toHaveBeenCalled()
        expect(storedRecord()).toEqual({ owner: '1', key, settled: true })

        await act(async () => {
            await result.current.retry()
            await result.current.submit(withdrawal)
        })
        expect(nextRequest).not.toHaveBeenCalled()
        expect(storedRecord()).toEqual({ owner: '1', key, settled: true })

        removeItem.mockRestore()
        act(() => {
            result.current.recheckStorage()
        })
        expect(result.current.status).toBe('success')
        expect(result.current.message).toBe('Пополнение выполнено')
        expect(result.current.storageError).toBe('')
        expect(storedRecord()).toBeNull()

        await act(async () => {
            await result.current.submit(withdrawal)
        })
        expect(nextRequest).toHaveBeenCalledTimes(1)
        expect(optionsOf(nextRequest.mock.calls[0]).idempotencyKey).not.toBe(key)
        expect(optionsOf(nextRequest.mock.calls[0]).body).toEqual(withdrawal)
        expect(result.current.status).toBe('success')
        expect(result.current.message).toBe('Вывод выполнен')
        expect(storedRecord()).toBeNull()
    })

    it('keeps a settled snapshot across clear until failed deletion is cleaned up', async () => {
        succeed()
        const removeItem = vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(() => {
            throw new DOMException('denied', 'SecurityError')
        })
        const { Wrapper } = setup()
        const { result } = renderHook(() => useTransfer(), { wrapper: Wrapper })

        await act(async () => {
            await result.current.submit(deposit)
        })
        const key = optionsOf(mocks.request.mock.calls[0]).idempotencyKey

        act(() => {
            result.current.clear()
        })
        expect(result.current.status).toBe('idle')
        expect(result.current.message).toBe('')
        expect(result.current.storageError).toBe(storageDeleteMessage)

        act(() => {
            result.current.recheckStorage()
        })
        expect(result.current.status).toBe('idle')
        expect(result.current.message).toBe('')
        expect(result.current.restored).toBeNull()
        expect(result.current.storageError).toBe(storageDeleteMessage)
        expect(mocks.request).toHaveBeenCalledTimes(1)
        expect(storedRecord()).toEqual({ owner: '1', key, settled: true })

        removeItem.mockRestore()
        act(() => {
            result.current.recheckStorage()
        })
        expect(result.current.status).toBe('idle')
        expect(result.current.message).toBe('')
        expect(result.current.storageError).toBe('')
        expect(mocks.request).toHaveBeenCalledTimes(1)
        expect(storedRecord()).toBeNull()

        await act(async () => {
            await result.current.submit(withdrawal)
        })
        expect(mocks.request).toHaveBeenCalledTimes(2)
        expect(optionsOf(mocks.request.mock.calls[1]).idempotencyKey).not.toBe(key)
        expect(result.current.status).toBe('success')
        expect(storedRecord()).toBeNull()
    })

    it('blocks retry on a storage conflict, preserves the other record, and restores its own attempt before sending', async () => {
        const seen: unknown[] = []
        mocks.request
            .mockRejectedValueOnce(new ApiError(500, 'COMMIT_UNKNOWN', 'unknown'))
            .mockImplementation(async (_method, _endpoint, options) => {
                const { idempotencyKey, body } = options as {
                    idempotencyKey: string
                    body: TransferBody
                }
                seen.push(storedRecord())
                return completed(idempotencyKey, body)
            })
        const { Wrapper } = setup()
        const { result } = renderHook(() => useTransfer(), { wrapper: Wrapper })

        await act(async () => {
            await result.current.submit(deposit)
        })
        const key = optionsOf(mocks.request.mock.calls[0]).idempotencyKey
        expect(result.current.status).toBe('unknown')

        seedAttempt('1', secondKey, withdrawal)
        act(() => {
            result.current.recheckStorage()
        })
        expect(result.current.status).toBe('unknown')
        expect(result.current.message).toBe(unknownResult)
        expect(result.current.storageError).toBe(storageConflictMessage)
        expect(storedRecord()).toEqual({ owner: '1', key: secondKey, body: withdrawal })

        await act(async () => {
            await result.current.retry()
            await result.current.submit(deposit)
        })
        expect(mocks.request).toHaveBeenCalledTimes(1)
        expect(result.current.status).toBe('unknown')
        expect(result.current.message).toBe(unknownResult)
        expect(result.current.storageError).toBe(storageConflictMessage)
        expect(storedRecord()).toEqual({ owner: '1', key: secondKey, body: withdrawal })

        sessionStorage.removeItem(attemptStorageKey('1'))
        act(() => {
            result.current.recheckStorage()
        })
        expect(result.current.status).toBe('unknown')
        expect(result.current.message).toBe(unknownResult)
        expect(result.current.storageError).toBe('')
        expect(storedRecord()).toBeNull()

        await act(async () => {
            await result.current.retry()
        })
        expect(mocks.request).toHaveBeenCalledTimes(2)
        expect(optionsOf(mocks.request.mock.calls[1]).idempotencyKey).toBe(key)
        expect(optionsOf(mocks.request.mock.calls[1]).body).toEqual(deposit)
        expect(seen).toEqual([{ owner: '1', key, body: deposit }])
        expect(result.current.status).toBe('success')
        expect(storedRecord()).toBeNull()
    })

    it('rechecks storage after a conflict is resolved by restoring the same attempt', async () => {
        mocks.request.mockRejectedValueOnce(new ApiError(500, 'COMMIT_UNKNOWN', 'unknown'))
        succeed()
        const { Wrapper } = setup()
        const { result } = renderHook(() => useTransfer(), { wrapper: Wrapper })

        await act(async () => {
            await result.current.submit(deposit)
        })
        const key = optionsOf(mocks.request.mock.calls[0]).idempotencyKey

        seedAttempt('1', secondKey, withdrawal)
        act(() => {
            result.current.recheckStorage()
        })
        expect(result.current.storageError).toBe(storageConflictMessage)
        expect(storedRecord()).toEqual({ owner: '1', key: secondKey, body: withdrawal })

        seedAttempt('1', key, deposit)
        act(() => {
            result.current.recheckStorage()
        })
        expect(result.current.status).toBe('unknown')
        expect(result.current.message).toBe(unknownResult)
        expect(result.current.restored).toEqual({ key, body: deposit })
        expect(result.current.storageError).toBe('')

        await act(async () => {
            await result.current.retry()
        })
        expect(mocks.request).toHaveBeenCalledTimes(2)
        expect(optionsOf(mocks.request.mock.calls[1]).idempotencyKey).toBe(key)
        expect(result.current.status).toBe('success')
        expect(storedRecord()).toBeNull()
    })

    it('blocks retry when storage cannot be read and rechecks after the error', async () => {
        mocks.request.mockRejectedValueOnce(new ApiError(500, 'COMMIT_UNKNOWN', 'unknown'))
        succeed()
        const { Wrapper } = setup()
        const { result } = renderHook(() => useTransfer(), { wrapper: Wrapper })

        await act(async () => {
            await result.current.submit(deposit)
        })
        const key = optionsOf(mocks.request.mock.calls[0]).idempotencyKey
        expect(storedRecord()).toEqual({ owner: '1', key, body: deposit })

        const getItem = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
            throw new DOMException('denied', 'SecurityError')
        })
        await act(async () => {
            await result.current.retry()
        })
        expect(mocks.request).toHaveBeenCalledTimes(1)
        expect(result.current.status).toBe('unknown')
        expect(result.current.message).toBe(unknownResult)
        expect(result.current.storageError).toContain('историю')

        getItem.mockRestore()
        expect(storedRecord()).toEqual({ owner: '1', key, body: deposit })
        act(() => {
            result.current.recheckStorage()
        })
        expect(result.current.status).toBe('unknown')
        expect(result.current.message).toBe(unknownResult)
        expect(result.current.restored).toEqual({ key, body: deposit })
        expect(result.current.storageError).toBe('')

        await act(async () => {
            await result.current.retry()
        })
        expect(mocks.request).toHaveBeenCalledTimes(2)
        expect(optionsOf(mocks.request.mock.calls[1]).idempotencyKey).toBe(key)
        expect(result.current.status).toBe('success')
        expect(storedRecord()).toBeNull()
    })

    it('reports a conflict on a concurrent replacement and restores the other attempt on recheck', async () => {
        const pending = deferred<TransferResult>()
        mocks.request.mockReturnValueOnce(pending.promise)
        const { Wrapper } = setup()
        const { result } = renderHook(() => useTransfer(), { wrapper: Wrapper })

        let request!: Promise<void>
        act(() => {
            request = result.current.submit(deposit)
        })
        await waitFor(() => expect(mocks.request).toHaveBeenCalledTimes(1))
        const key = optionsOf(mocks.request.mock.calls[0]).idempotencyKey

        seedAttempt('1', secondKey, withdrawal)
        await act(async () => {
            pending.resolve(completed(key, deposit))
            await request
        })

        expect(result.current.status).toBe('success')
        expect(result.current.message).toBe('Пополнение выполнено')
        expect(result.current.restored).toBeNull()
        expect(result.current.storageError).toBe(storageConflictMessage)
        expect(storedRecord()).toEqual({ owner: '1', key: secondKey, body: withdrawal })
        expect(mocks.request).toHaveBeenCalledTimes(1)

        act(() => {
            result.current.recheckStorage()
        })
        expect(result.current.status).toBe('unknown')
        expect(result.current.message).toBe(unknownResult)
        expect(result.current.restored).toEqual({ key: secondKey, body: withdrawal })
        expect(result.current.storageError).toBe('')
        expect(storedRecord()).toEqual({ owner: '1', key: secondKey, body: withdrawal })
        expect(mocks.request).toHaveBeenCalledTimes(1)

        await act(async () => {
            await result.current.submit(deposit)
        })
        expect(mocks.request).toHaveBeenCalledTimes(1)
        expect(storedRecord()).toEqual({ owner: '1', key: secondKey, body: withdrawal })
    })

    it('restores the other attempt when a settled snapshot is replaced in storage', async () => {
        succeed()
        const removeItem = vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(() => {
            throw new DOMException('denied', 'SecurityError')
        })
        const { Wrapper } = setup()
        const { result } = renderHook(() => useTransfer(), { wrapper: Wrapper })

        await act(async () => {
            await result.current.submit(deposit)
        })
        const key = optionsOf(mocks.request.mock.calls[0]).idempotencyKey
        expect(result.current.status).toBe('success')
        expect(storedRecord()).toEqual({ owner: '1', key, settled: true })

        seedAttempt('1', secondKey, withdrawal)
        act(() => {
            result.current.recheckStorage()
        })
        expect(result.current.status).toBe('unknown')
        expect(result.current.message).toBe(unknownResult)
        expect(result.current.restored).toEqual({ key: secondKey, body: withdrawal })
        expect(result.current.storageError).toBe('')
        expect(storedRecord()).toEqual({ owner: '1', key: secondKey, body: withdrawal })
        expect(mocks.request).toHaveBeenCalledTimes(1)

        removeItem.mockRestore()
    })

    it('does not offer the finished attempt again after remount when deletion failed', async () => {
        succeed()
        const removeItem = vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(() => {
            throw new DOMException('denied', 'SecurityError')
        })
        const { Wrapper } = setup()
        const first = renderHook(() => useTransfer(), { wrapper: Wrapper })

        await act(async () => {
            await first.result.current.submit(deposit)
        })
        const key = optionsOf(mocks.request.mock.calls[0]).idempotencyKey
        expect(first.result.current.status).toBe('success')
        expect(storedRecord()).toEqual({ owner: '1', key, settled: true })

        first.unmount()

        const second = renderHook(() => useTransfer(), { wrapper: Wrapper })
        expect(second.result.current.status).toBe('idle')
        expect(second.result.current.message).toBe('')
        expect(second.result.current.restored).toBeNull()
        expect(second.result.current.storageError).toBe(storageDeleteMessage)
        expect(mocks.request).toHaveBeenCalledTimes(1)
        expect(storedRecord()).toEqual({ owner: '1', key, settled: true })

        await act(async () => {
            await second.result.current.retry()
            await second.result.current.submit(withdrawal)
        })
        expect(mocks.request).toHaveBeenCalledTimes(1)
        expect(storedRecord()).toEqual({ owner: '1', key, settled: true })

        removeItem.mockRestore()
        act(() => {
            second.result.current.recheckStorage()
        })
        expect(second.result.current.status).toBe('idle')
        expect(second.result.current.storageError).toBe('')
        expect(storedRecord()).toBeNull()

        await act(async () => {
            await second.result.current.submit(withdrawal)
        })
        expect(mocks.request).toHaveBeenCalledTimes(2)
        expect(optionsOf(mocks.request.mock.calls[1]).idempotencyKey).not.toBe(key)
        expect(optionsOf(mocks.request.mock.calls[1]).body).toEqual(withdrawal)
        expect(second.result.current.status).toBe('success')
        expect(storedRecord()).toBeNull()
    })

    it('fails closed when neither deletion nor marker write is possible', async () => {
        const pending = deferred<TransferResult>()
        mocks.request.mockReturnValueOnce(pending.promise)
        const { Wrapper } = setup()
        const { result, rerender } = renderHook(() => useTransfer(), { wrapper: Wrapper })

        let request!: Promise<void>
        act(() => {
            request = result.current.submit(deposit)
        })
        await waitFor(() => expect(mocks.request).toHaveBeenCalledTimes(1))
        const key = optionsOf(mocks.request.mock.calls[0]).idempotencyKey
        expect(storedRecord()).toEqual({ owner: '1', key, body: deposit })

        const removeItem = vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(() => {
            throw new DOMException('denied', 'SecurityError')
        })
        const setItem = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
            throw new DOMException('quota', 'QuotaExceededError')
        })
        await act(async () => {
            pending.resolve(completed(key, deposit))
            await request
        })

        expect(result.current.status).toBe('success')
        expect(result.current.message).toBe('Пополнение выполнено')
        expect(result.current.restored).toBeNull()
        expect(result.current.storageError).toBe(storageDeleteMessage)
        expect(storedRecord()).toEqual({ owner: '1', key, body: deposit })

        const nextRequest = vi.fn<RequestFn>()
        nextRequest.mockImplementation(successImplementation)
        act(() => {
            mocks.active = nextRequest
            rerender()
        })
        expect(result.current.status).toBe('success')
        expect(result.current.message).toBe('Пополнение выполнено')
        expect(result.current.restored).toBeNull()
        expect(result.current.storageError).toBe(storageDeleteMessage)
        expect(nextRequest).not.toHaveBeenCalled()
        expect(storedRecord()).toEqual({ owner: '1', key, body: deposit })

        await act(async () => {
            await result.current.retry()
            await result.current.submit(withdrawal)
        })
        expect(nextRequest).not.toHaveBeenCalled()
        expect(storedRecord()).toEqual({ owner: '1', key, body: deposit })

        removeItem.mockRestore()
        setItem.mockRestore()
        act(() => {
            result.current.recheckStorage()
        })
        expect(result.current.status).toBe('success')
        expect(result.current.storageError).toBe('')
        expect(storedRecord()).toBeNull()
    })
})
