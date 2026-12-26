// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
    attemptStorageKey,
    clearAttempt,
    clearMarker,
    createAttempt,
    isConfirmedTransfer,
    markAttempt,
    readAttempt,
    readErrorMessage,
    saveAttempt,
    saveErrorMessage,
    storedAttemptSchema,
    storedMarkerSchema,
    storageDeleteMessage,
    storageSaveMessage,
    sameAttempt,
    type TransferAttempt,
} from './recovery'
import type { TransferBody } from './types'

const firstKey = '00000000-0000-4000-8000-000000000001'
const secondKey = '00000000-0000-4000-8000-000000000002'
const deposit: TransferBody = { asset_id: '1', direction: 'DEPOSIT', amount: '10.5' }

function storedRecord(attempt: TransferAttempt, owner = '1') {
    return { owner, key: attempt.key, body: attempt.body }
}

function transferResult(key: string, overrides: Record<string, unknown> = {}) {
    return {
        id: '7',
        account_id: '3',
        asset_id: '1',
        amount: '10.5',
        direction: 'DEPOSIT',
        request_key: key,
        status: 'COMPLETED',
        created_at: '2026-01-02T03:04:05Z',
        completed_at: '2026-01-02T03:04:06Z',
        ...overrides,
    }
}

beforeEach(() => {
    sessionStorage.clear()
})

afterEach(() => {
    vi.restoreAllMocks()
})

describe('transfer attempt snapshot', () => {
    it('creates an immutable body and copies the exact string fields', () => {
        const body: TransferBody = {
            asset_id: '1',
            direction: 'DEPOSIT',
            amount: '10.50000000000000000000',
        }
        const attempt = createAttempt(body, firstKey)

        body.amount = '999'
        body.asset_id = '2'

        expect(attempt.key).toBe(firstKey)
        expect(attempt.body).toEqual({
            asset_id: '1',
            direction: 'DEPOSIT',
            amount: '10.50000000000000000000',
        })
        expect(Object.isFrozen(attempt)).toBe(true)
        expect(Object.isFrozen(attempt.body)).toBe(true)
    })

    it.each([
        { asset_id: '0', direction: 'DEPOSIT', amount: '1' },
        { asset_id: '-1', direction: 'DEPOSIT', amount: '1' },
        { asset_id: '01', direction: 'DEPOSIT', amount: '1' },
        { asset_id: '9223372036854775808', direction: 'DEPOSIT', amount: '1' },
        { asset_id: '1', direction: 'DEPOSIT', amount: '0' },
        { asset_id: '1', direction: 'DEPOSIT', amount: '-1' },
        { asset_id: '1', direction: 'DEPOSIT', amount: '1,5' },
        { asset_id: '1', direction: 'DEPOSIT', amount: '1.123456789012345678901' },
        { asset_id: '1', direction: 'DEPOSIT', amount: '123456789012345678901' },
        { asset_id: '1', direction: 'TRANSFER', amount: '1' },
    ])('rejects an invalid body: $#', (body) => {
        expect(() => createAttempt(body as TransferBody, firstKey)).toThrow()
    })

    it('rejects a key that is not a UUID', () => {
        expect(() => createAttempt(deposit, 'key')).toThrow()
    })

    it('accepts the full 20+20 precision and positive int64 boundaries', () => {
        const body: TransferBody = {
            asset_id: '9223372036854775807',
            direction: 'WITHDRAW',
            amount: '12345678901234567890.12345678901234567890',
        }
        const attempt = createAttempt(body, firstKey)

        expect(attempt.body).toEqual(body)
    })
})

describe('transfer attempt storage', () => {
    it('stores strictly the owner, key and body without extra fields', () => {
        const attempt = createAttempt(deposit, firstKey)

        expect(saveAttempt('1', attempt)).toEqual({ kind: 'saved' })

        const raw = sessionStorage.getItem(attemptStorageKey('1')) ?? ''
        expect(JSON.parse(raw)).toEqual(storedRecord(attempt))
        expect(Object.keys(JSON.parse(raw) as object).sort()).toEqual(['body', 'key', 'owner'])
        expect(storedAttemptSchema.safeParse(JSON.parse(raw)).success).toBe(true)
        expect(readAttempt('1')).toEqual({ attempt, error: '' })
        expect(readAttempt('2')).toEqual({ attempt: null, error: '' })
    })

    it('strictly rejects corrupted records and another user snapshot', () => {
        const attempt = createAttempt(deposit, firstKey)
        const key = attemptStorageKey('1')

        sessionStorage.setItem(key, '{')
        expect(readAttempt('1')).toEqual({ attempt: null, error: 'corrupt' })

        sessionStorage.setItem(key, JSON.stringify({ ...storedRecord(attempt), token: 'secret' }))
        expect(readAttempt('1')).toEqual({ attempt: null, error: 'corrupt' })

        sessionStorage.setItem(
            key,
            JSON.stringify({ ...storedRecord(attempt), body: { ...attempt.body, amount: '0' } }),
        )
        expect(readAttempt('1')).toEqual({ attempt: null, error: 'corrupt' })

        sessionStorage.setItem(key, JSON.stringify(storedRecord(attempt, '2')))
        expect(readAttempt('1')).toEqual({ attempt: null, error: 'foreign' })

        sessionStorage.setItem(key, JSON.stringify({ ...storedRecord(attempt), key: 'key' }))
        expect(readAttempt('1')).toEqual({ attempt: null, error: 'corrupt' })
    })

    it('reports unreadable storage and never deletes a damaged record', () => {
        const attempt = createAttempt(deposit, firstKey)
        const key = attemptStorageKey('1')
        const raw = JSON.stringify({ ...storedRecord(attempt), key: 'broken' })
        sessionStorage.setItem(key, raw)
        const getItem = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
            throw new DOMException('denied', 'SecurityError')
        })

        expect(readAttempt('1')).toEqual({ attempt: null, error: 'unavailable' })
        expect(saveAttempt('1', attempt)).toEqual({ kind: 'failed', error: 'unavailable' })
        expect(clearAttempt('1', attempt)).toBe('failed')
        expect(readErrorMessage('unavailable')).toContain('историю')
        expect(readErrorMessage('unavailable')).toContain('администратору')
        expect(raw).not.toBe('')

        getItem.mockRestore()
        expect(sessionStorage.getItem(key)).toBe(raw)
    })

    it('refuses to overwrite an existing, corrupt or foreign record', () => {
        const first = createAttempt(deposit, firstKey)
        const second = createAttempt(
            { asset_id: '2', direction: 'WITHDRAW', amount: '2' },
            secondKey,
        )

        expect(saveAttempt('1', first)).toEqual({ kind: 'saved' })
        expect(saveAttempt('1', second)).toEqual({ kind: 'existing', attempt: first })
        expect(readAttempt('1').attempt?.key).toBe(firstKey)

        const key = attemptStorageKey('1')
        sessionStorage.setItem(key, '{')
        expect(saveAttempt('1', second)).toEqual({ kind: 'failed', error: 'corrupt' })
        expect(sessionStorage.getItem(key)).toBe('{')

        sessionStorage.setItem(key, JSON.stringify(storedRecord(first, '2')))
        expect(saveAttempt('1', second)).toEqual({ kind: 'failed', error: 'foreign' })
        expect(readAttempt('1').error).toBe('foreign')
    })

    it('reports a storage write failure and a write that did not persist', () => {
        const attempt = createAttempt(deposit, firstKey)
        const setItem = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
            throw new DOMException('quota', 'QuotaExceededError')
        })

        expect(saveAttempt('1', attempt)).toEqual({ kind: 'failed', error: 'unavailable' })
        expect(saveErrorMessage('unavailable')).toBe(storageSaveMessage)
        expect(storageSaveMessage).toContain('историю')
        expect(storageSaveMessage).toContain('администратору')

        setItem.mockImplementation(() => undefined)
        expect(saveAttempt('1', attempt)).toEqual({ kind: 'failed', error: 'unavailable' })
        expect(readAttempt('1').attempt).toBeNull()
    })

    it('clears only the matching own record', () => {
        const first = createAttempt(deposit, firstKey)
        const second = createAttempt(deposit, secondKey)
        const key = attemptStorageKey('1')

        expect(clearAttempt('1', first)).toBe('cleared')

        sessionStorage.setItem(key, JSON.stringify(storedRecord(first)))
        expect(clearAttempt('1', second)).toBe('mismatch')
        expect(readAttempt('1').attempt?.key).toBe(firstKey)

        const changed: TransferAttempt = { key: firstKey, body: { ...first.body, amount: '11' } }
        expect(sameAttempt(first, changed)).toBe(false)
        expect(clearAttempt('1', changed)).toBe('mismatch')
        expect(readAttempt('1').attempt?.key).toBe(firstKey)

        expect(clearAttempt('1', first)).toBe('cleared')
        expect(sessionStorage.getItem(key)).toBeNull()
    })

    it('reports deletion and verification failures without touching a damaged record', () => {
        const attempt = createAttempt(deposit, firstKey)
        const key = attemptStorageKey('1')
        const raw = JSON.stringify(storedRecord(attempt))
        sessionStorage.setItem(key, raw)

        const removeItem = vi
            .spyOn(Storage.prototype, 'removeItem')
            .mockImplementation(() => undefined)
        expect(clearAttempt('1', attempt)).toBe('failed')
        expect(sessionStorage.getItem(key)).toBe(raw)

        removeItem.mockImplementation(() => {
            throw new DOMException('denied', 'SecurityError')
        })
        expect(clearAttempt('1', attempt)).toBe('failed')
        expect(storageDeleteMessage).toContain('историю')
        expect(storageDeleteMessage).toContain('администратору')

        removeItem.mockRestore()
        sessionStorage.setItem(key, '{')
        expect(clearAttempt('1', attempt)).toBe('mismatch')
        expect(sessionStorage.getItem(key)).toBe('{')
    })

    it('stores a strict completion marker without a body and never reads it as an attempt', () => {
        const attempt = createAttempt(deposit, firstKey)
        const key = attemptStorageKey('1')

        expect(saveAttempt('1', attempt)).toEqual({ kind: 'saved' })
        expect(markAttempt('1', attempt)).toBe('marked')

        const raw = sessionStorage.getItem(key) ?? ''
        const parsed = JSON.parse(raw)
        expect(parsed).toEqual({ owner: '1', key: firstKey, settled: true })
        expect(Object.keys(parsed as object).sort()).toEqual(['key', 'owner', 'settled'])
        expect(storedMarkerSchema.safeParse(parsed).success).toBe(true)
        expect(storedAttemptSchema.safeParse(parsed).success).toBe(false)
        expect(readAttempt('1')).toEqual({
            attempt: null,
            marker: { key: firstKey },
            error: '',
        })

        expect(clearMarker('1', { key: secondKey })).toBe('mismatch')
        expect(sessionStorage.getItem(key)).toBe(raw)
        expect(clearAttempt('1', attempt)).toBe('cleared')
        expect(sessionStorage.getItem(key)).toBeNull()
    })

    it('refuses to write a marker over another attempt, corrupt or foreign record', () => {
        const first = createAttempt(deposit, firstKey)
        const second = createAttempt(deposit, secondKey)
        const key = attemptStorageKey('1')

        expect(saveAttempt('1', second)).toEqual({ kind: 'saved' })
        expect(markAttempt('1', first)).toBe('mismatch')
        expect(readAttempt('1').attempt?.key).toBe(secondKey)

        sessionStorage.setItem(key, '{')
        expect(markAttempt('1', first)).toBe('mismatch')
        expect(sessionStorage.getItem(key)).toBe('{')

        sessionStorage.setItem(key, JSON.stringify(storedRecord(first, '2')))
        expect(markAttempt('1', first)).toBe('mismatch')
        expect(readAttempt('1').error).toBe('foreign')
    })

    it('reports a marker write failure without removing the matching attempt', () => {
        const attempt = createAttempt(deposit, firstKey)
        const key = attemptStorageKey('1')
        expect(saveAttempt('1', attempt)).toEqual({ kind: 'saved' })

        const setItem = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
            throw new DOMException('quota', 'QuotaExceededError')
        })
        expect(markAttempt('1', attempt)).toBe('failed')
        expect(readAttempt('1')).toEqual({ attempt, error: '' })
        expect(sessionStorage.getItem(key)).toBe(
            JSON.stringify({ owner: '1', key: firstKey, body: attempt.body }),
        )
        setItem.mockRestore()
    })
})

describe('transfer result confirmation', () => {
    it('confirms COMPLETED with the same key and values regardless of zero padding', () => {
        const attempt = createAttempt(deposit, firstKey)

        expect(isConfirmedTransfer(transferResult(firstKey), attempt)).toBe(true)
        expect(
            isConfirmedTransfer(
                transferResult(firstKey, { asset_id: '0001', amount: '010.5000' }),
                attempt,
            ),
        ).toBe(true)

        const preciseBody: TransferBody = {
            asset_id: '9223372036854775807',
            direction: 'WITHDRAW',
            amount: '12345678901234567890.12345678901234567890',
        }
        const precise = createAttempt(preciseBody, secondKey)
        expect(
            isConfirmedTransfer(
                transferResult(secondKey, {
                    asset_id: '9223372036854775807',
                    amount: '12345678901234567890.12345678901234567890',
                    direction: 'WITHDRAW',
                }),
                precise,
            ),
        ).toBe(true)
    })

    it.each([
        ['wrong key', { request_key: secondKey }],
        ['wrong amount', { amount: '10.50000000000000000001' }],
        ['wrong asset', { asset_id: '2' }],
        ['wrong direction', { direction: 'WITHDRAW' }],
        ['rejected result', { status: 'REJECTED' }],
        ['missing completion time', { completed_at: null }],
        ['missing request key', { request_key: '' }],
        ['extra field', { account: '1' }],
        ['negative amount', { amount: '-10.5' }],
    ])('rejects a 201 response with %s', (_name, overrides) => {
        const attempt = createAttempt(deposit, firstKey)
        expect(isConfirmedTransfer(transferResult(firstKey, overrides), attempt)).toBe(false)
    })

    it.each([
        null,
        'ok',
        {},
        transferResult(firstKey, { id: '' }),
        transferResult(firstKey, { status: 'OPEN' }),
        transferResult(firstKey, { created_at: '' }),
        { ...transferResult(firstKey), amount: 10.5 },
    ])('rejects a malformed 201 response: %#', (value) => {
        const attempt = createAttempt(deposit, firstKey)
        expect(isConfirmedTransfer(value, attempt)).toBe(false)
    })
})
