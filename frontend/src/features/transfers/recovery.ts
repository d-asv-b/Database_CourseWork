import Decimal from 'decimal.js'
import { z } from 'zod'
import type { TransferBody } from './types'

const maxInt64 = 9223372036854775807n
const minInt64 = -9223372036854775808n
const positiveInt64Pattern = /^[1-9][0-9]{0,18}$/
const int64Pattern = /^-?[0-9]{1,20}$/
const amountPattern = /^[0-9]{1,20}(?:\.[0-9]{1,20})?$/
const responseAmountPattern = /^-?[0-9]{1,20}(?:\.[0-9]{1,20})?$/
const storagePrefix = 'wallet.transfer.attempt.'
const storageHints = 'Проверьте историю переводов или обратитесь к администратору.'

function inInt64Range(value: string) {
    const number = BigInt(value)
    return number >= minInt64 && number <= maxInt64
}

function isPositiveInt64(value: string) {
    return positiveInt64Pattern.test(value) && inInt64Range(value)
}

function isInt64(value: string) {
    return int64Pattern.test(value) && inInt64Range(value)
}

function isPositiveAmount(value: string) {
    return amountPattern.test(value) && /[1-9]/.test(value)
}

function isResponseAmount(value: string) {
    return responseAmountPattern.test(value)
}

export const transferBodySchema = z.strictObject({
    asset_id: z.string().refine(isPositiveInt64, 'Некорректный идентификатор актива'),
    direction: z.enum(['DEPOSIT', 'WITHDRAW']),
    amount: z.string().refine(isPositiveAmount, 'Некорректная сумма перевода'),
})

export const storedAttemptSchema = z.strictObject({
    owner: z.string().refine(isPositiveInt64, 'Некорректный владелец попытки'),
    key: z.uuid(),
    body: transferBodySchema,
})

// Маркер завершения хранит только владельца и ключ: тела перевода в нём нет,
// поэтому его нельзя повторно отправить даже после перезагрузки страницы.
export const storedMarkerSchema = z.strictObject({
    owner: z.string().refine(isPositiveInt64, 'Некорректный владелец попытки'),
    key: z.uuid(),
    settled: z.literal(true),
})

const transferResultSchema = z.strictObject({
    id: z.string().refine(isInt64, 'Некорректный идентификатор перевода'),
    account_id: z.string().refine(isInt64, 'Некорректный идентификатор счёта'),
    asset_id: z.string().refine(isInt64, 'Некорректный идентификатор актива'),
    amount: z.string().refine(isResponseAmount, 'Некорректная сумма перевода'),
    direction: z.enum(['DEPOSIT', 'WITHDRAW']),
    request_key: z.string().min(1),
    status: z.enum(['COMPLETED', 'REJECTED']),
    created_at: z.string().min(1),
    completed_at: z.string().min(1).nullable(),
})

export type TransferAttempt = Readonly<{
    key: string
    body: Readonly<TransferBody>
}>

export type TransferMarker = Readonly<{
    key: string
}>

export type StorageProblem = 'unavailable' | 'corrupt' | 'foreign' | 'conflict'
export type ReadProblem = Exclude<StorageProblem, 'conflict'>

export type AttemptRead =
    | { readonly attempt: TransferAttempt; readonly error: '' }
    | { readonly attempt: null; readonly marker: TransferMarker; readonly error: '' }
    | { readonly attempt: null; readonly error: '' | ReadProblem }

export type AttemptSave =
    | { readonly kind: 'saved' }
    | { readonly kind: 'existing'; readonly attempt: TransferAttempt }
    | { readonly kind: 'failed'; readonly error: StorageProblem }

export type AttemptClear = 'cleared' | 'mismatch' | 'failed'
export type AttemptMark = 'marked' | 'cleared' | 'mismatch' | 'failed'

const readMessages: Record<ReadProblem, string> = {
    unavailable: `Не удалось прочитать сохранённые данные о переводе. Новые переводы недоступны. ${storageHints}`,
    corrupt: `Сохранённые данные о переводе повреждены. Новые переводы недоступны. ${storageHints}`,
    foreign: `Сохранённые данные о переводе принадлежат другому пользователю. Новые переводы недоступны. ${storageHints}`,
}

export const storageSaveMessage = `Не удалось сохранить данные о переводе. Перевод не отправлен. ${storageHints}`
export const storageDeleteMessage = `Операция завершена, но не удалось удалить сохранённые данные о переводе. Новые переводы недоступны. ${storageHints}`
export const storageConflictMessage = `Обнаружена другая сохранённая попытка перевода. Новые переводы недоступны. ${storageHints}`

export function readErrorMessage(problem: ReadProblem) {
    return readMessages[problem]
}

export function saveErrorMessage(problem: StorageProblem) {
    if (problem === 'corrupt' || problem === 'foreign') {
        return readMessages[problem]
    }

    if (problem === 'conflict') {
        return storageConflictMessage
    }

    return storageSaveMessage
}

export function attemptStorageKey(owner: string) {
    return `${storagePrefix}${owner}`
}

export function createAttempt(body: TransferBody, key: string): TransferAttempt {
    const parsed = transferBodySchema.safeParse(body)
    if (!parsed.success) {
        throw new Error('Некорректные данные перевода')
    }

    if (!z.uuid().safeParse(key).success) {
        throw new Error('Некорректный ключ операции')
    }

    return Object.freeze({
        key,
        body: Object.freeze({
            asset_id: parsed.data.asset_id,
            direction: parsed.data.direction,
            amount: parsed.data.amount,
        }),
    })
}

export function sameAttempt(left: TransferAttempt, right: TransferAttempt) {
    return (
        left.key === right.key &&
        left.body.asset_id === right.body.asset_id &&
        left.body.direction === right.body.direction &&
        left.body.amount === right.body.amount
    )
}

function readRaw(owner: string) {
    try {
        if (typeof sessionStorage === 'undefined') {
            return { raw: null, error: 'unavailable' as const }
        }

        return { raw: sessionStorage.getItem(attemptStorageKey(owner)), error: '' as const }
    } catch {
        return { raw: null, error: 'unavailable' as const }
    }
}

function parseStored(raw: string, owner: string): AttemptRead {
    let value: unknown
    try {
        value = JSON.parse(raw)
    } catch {
        return { attempt: null, error: 'corrupt' }
    }

    const parsed = storedAttemptSchema.safeParse(value)
    if (parsed.success) {
        if (parsed.data.owner !== owner) {
            return { attempt: null, error: 'foreign' }
        }

        return {
            attempt: createAttempt(parsed.data.body, parsed.data.key),
            error: '',
        }
    }

    const marker = storedMarkerSchema.safeParse(value)
    if (marker.success) {
        if (marker.data.owner !== owner) {
            return { attempt: null, error: 'foreign' }
        }

        return {
            attempt: null,
            marker: { key: marker.data.key },
            error: '',
        }
    }

    return { attempt: null, error: 'corrupt' }
}

export function readAttempt(owner: string): AttemptRead {
    const { raw, error } = readRaw(owner)
    if (error) {
        return { attempt: null, error }
    }

    if (raw === null) {
        return { attempt: null, error: '' }
    }

    return parseStored(raw, owner)
}

export function saveAttempt(owner: string, attempt: TransferAttempt): AttemptSave {
    const current = readAttempt(owner)
    if (current.error) {
        return { kind: 'failed', error: current.error }
    }

    if (current.attempt) {
        return { kind: 'existing', attempt: current.attempt }
    }

    const record = storedAttemptSchema.safeParse({
        owner,
        key: attempt.key,
        body: attempt.body,
    })
    if (!record.success) {
        return { kind: 'failed', error: 'corrupt' }
    }

    try {
        sessionStorage.setItem(attemptStorageKey(owner), JSON.stringify(record.data))
    } catch {
        return { kind: 'failed', error: 'unavailable' }
    }

    const stored = readAttempt(owner)
    if (stored.error) {
        return { kind: 'failed', error: stored.error }
    }

    if (!stored.attempt) {
        return { kind: 'failed', error: 'unavailable' }
    }

    if (!sameAttempt(stored.attempt, attempt)) {
        return { kind: 'failed', error: 'conflict' }
    }

    return { kind: 'saved' }
}

function removeStored(owner: string): AttemptClear {
    try {
        sessionStorage.removeItem(attemptStorageKey(owner))
    } catch {
        return 'failed'
    }

    const after = readAttempt(owner)
    if (after.error || after.attempt || 'marker' in after) {
        return 'failed'
    }

    return 'cleared'
}

export function clearAttempt(owner: string, attempt: TransferAttempt): AttemptClear {
    const current = readAttempt(owner)
    if (current.error === 'unavailable') {
        return 'failed'
    }

    if (current.error) {
        return 'mismatch'
    }

    if ('marker' in current) {
        if (current.marker.key !== attempt.key) {
            return 'mismatch'
        }

        return removeStored(owner)
    }

    if (!current.attempt) {
        return 'cleared'
    }

    if (!sameAttempt(current.attempt, attempt)) {
        return 'mismatch'
    }

    return removeStored(owner)
}

export function clearMarker(owner: string, marker: TransferMarker): AttemptClear {
    const current = readAttempt(owner)
    if (current.error === 'unavailable') {
        return 'failed'
    }

    if (current.error) {
        return 'mismatch'
    }

    if ('marker' in current) {
        if (current.marker.key !== marker.key) {
            return 'mismatch'
        }

        return removeStored(owner)
    }

    return current.attempt ? 'mismatch' : 'cleared'
}

// При сломанном removeItem заменяет только совпадающую свою запись строгим маркером без тела.
export function markAttempt(owner: string, attempt: TransferAttempt): AttemptMark {
    const current = readAttempt(owner)
    if (current.error === 'unavailable') {
        return 'failed'
    }

    if (current.error) {
        return 'mismatch'
    }

    if ('marker' in current) {
        return current.marker.key === attempt.key ? 'marked' : 'mismatch'
    }

    if (!current.attempt) {
        return 'cleared'
    }

    if (!sameAttempt(current.attempt, attempt)) {
        return 'mismatch'
    }

    const record = storedMarkerSchema.safeParse({
        owner,
        key: attempt.key,
        settled: true,
    })
    if (!record.success) {
        return 'failed'
    }

    try {
        sessionStorage.setItem(attemptStorageKey(owner), JSON.stringify(record.data))
    } catch {
        return 'failed'
    }

    const after = readAttempt(owner)
    if (after.error || !('marker' in after) || after.marker.key !== attempt.key) {
        return 'failed'
    }

    return 'marked'
}

function sameBigInt(left: string, right: string) {
    try {
        return BigInt(left) === BigInt(right)
    } catch {
        return false
    }
}

// decimal.js сравнивает значения без двоичной арифметики, поэтому нули в хвосте не важны.
function sameDecimal(left: string, right: string) {
    try {
        const first = new Decimal(left)
        const second = new Decimal(right)
        return first.isFinite() && second.isFinite() && first.eq(second)
    } catch {
        return false
    }
}

// Успехом считается только подтверждённый сервером COMPLETED с тем же ключом и телом перевода.
export function isConfirmedTransfer(value: unknown, attempt: TransferAttempt) {
    const parsed = transferResultSchema.safeParse(value)
    if (!parsed.success) {
        return false
    }

    const result = parsed.data
    const completed = result.status === 'COMPLETED' && result.completed_at !== null

    return (
        completed &&
        result.request_key === attempt.key &&
        result.direction === attempt.body.direction &&
        sameBigInt(result.asset_id, attempt.body.asset_id) &&
        sameDecimal(result.amount, attempt.body.amount)
    )
}
