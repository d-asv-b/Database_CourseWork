import { z } from 'zod'
import type { MarketPair } from '@/features/market/types'
import type { OrderBody } from './schemas'
import type { Order } from './types'

const market = z.object({
    id: z.string(),
    base_asset_id: z.string(),
    quote_asset_id: z.string(),
    status: z.enum(['ACTIVE', 'INACTIVE']),
    tick_size: z.string(),
    quantity_step: z.string(),
    min_quantity: z.string(),
})

const pair = z.object({
    market,
    base: z.string(),
    quote: z.string(),
    baseName: z.string(),
    quoteName: z.string(),
    quoteDecimals: z.number(),
})

const body = z.object({
    request_key: z.string(),
    market_id: z.string(),
    side: z.enum(['BUY', 'SELL']),
    order_type: z.enum(['LIMIT', 'MARKET']),
    quantity: z.string(),
    price: z.string().nullable().optional(),
    max_quote_amount: z.string().nullable().optional(),
})

const attempt = z
    .object({
        key: z.uuid(),
        body,
        pair,
        error: z.string().optional(),
    })
    .superRefine((value, ctx) => {
        if (value.key !== value.body.request_key) {
            ctx.addIssue({ code: 'custom', path: ['key'], message: 'Ключ не совпадает с телом' })
        }
        if (value.body.market_id !== value.pair.market.id) {
            ctx.addIssue({
                code: 'custom',
                path: ['pair', 'market', 'id'],
                message: 'Пара не совпадает с рынком заявки',
            })
        }
    })

export type Attempt = {
    readonly key: string
    readonly body: OrderBody
    readonly pair: MarketPair
    readonly error?: string
}

export interface PlacementResult {
    readonly order: Order
    readonly pair: MarketPair
}

export interface RecoveryEntry {
    readonly attempt?: Attempt
    readonly error: string
    readonly pending: boolean
    readonly result?: PlacementResult
}

function snapshotPair(value: MarketPair): MarketPair {
    return Object.freeze({
        ...value,
        market: Object.freeze({ ...value.market }),
    })
}

export function createAttempt(value: MarketPair, payload: OrderBody): Attempt {
    const key = payload.request_key
    if (!key) {
        throw new Error('Не задан ключ заявки')
    }

    return Object.freeze({
        key,
        body: Object.freeze({ ...payload }),
        pair: snapshotPair(value),
    })
}

// Только текущая вкладка. При недоступном хранилище сохраняем команду до перезагрузки.
const entries = new Map<string, RecoveryEntry>()
const listeners = new Map<string, Set<() => void>>()

function readStored(id: string): string | null {
    try {
        if (typeof sessionStorage === 'undefined') {
            return null
        }

        return sessionStorage.getItem(id)
    } catch {
        return null
    }
}

function writeAttempt(id: string, value?: Attempt) {
    try {
        if (typeof sessionStorage === 'undefined') {
            return
        }

        if (value) {
            sessionStorage.setItem(id, JSON.stringify(value))
        } else {
            sessionStorage.removeItem(id)
        }
    } catch {
        // Копия остаётся в памяти.
    }
}

function parseStored(raw: string): Attempt | undefined {
    try {
        return attempt.parse(JSON.parse(raw)) as Attempt
    } catch {
        // Повреждённая запись не должна блокировать форму.
        return undefined
    }
}

function notify(id: string) {
    const current = listeners.get(id)
    if (!current) {
        return
    }

    for (const listener of [...current]) {
        listener()
    }
}

function entryFor(id: string): RecoveryEntry {
    const existing = entries.get(id)
    if (existing) {
        // Память вкладки важнее хранилища: очистка или квота не должны терять ключ.
        return existing
    }

    const raw = readStored(id)
    const restored = raw ? parseStored(raw) : undefined
    const loaded: RecoveryEntry = {
        attempt: restored,
        error: restored?.error ?? '',
        pending: false,
    }
    entries.set(id, loaded)
    return loaded
}

function publish(id: string, value: RecoveryEntry) {
    entries.set(id, value)
    notify(id)
}

function withoutError(value: Attempt): Attempt {
    if (!value.error) {
        return value
    }

    return Object.freeze({
        key: value.key,
        body: value.body,
        pair: value.pair,
    })
}

export function subscribeEntry(id: string, listener: () => void) {
    let current = listeners.get(id)
    if (!current) {
        current = new Set()
        listeners.set(id, current)
    }
    current.add(listener)

    return () => {
        current?.delete(listener)
        if (current && current.size === 0) {
            listeners.delete(id)
        }
    }
}

export function readEntry(id: string) {
    return entryFor(id)
}

export function readAttempt(id: string) {
    return entryFor(id).attempt
}

export function saveAttempt(id: string, value: Attempt) {
    writeAttempt(id, value)
    const current = entryFor(id)
    publish(id, {
        ...current,
        attempt: value,
        error: value.error ?? '',
    })
}

export function clearAttempt(id: string, key: string) {
    const current = entryFor(id)
    if (current.attempt?.key !== key) {
        return
    }

    writeAttempt(id)
    publish(id, {
        ...current,
        attempt: undefined,
        error: '',
    })
}

export function beginAttempt(id: string, value: Attempt) {
    const active = withoutError(value)
    writeAttempt(id, active)
    const current = entryFor(id)
    publish(id, {
        ...current,
        attempt: active,
        error: '',
        pending: true,
        result: undefined,
    })
}

export function completeAttempt(id: string, key: string, result: PlacementResult) {
    const current = entryFor(id)
    if (current.attempt?.key !== key) {
        return
    }

    writeAttempt(id)
    publish(id, {
        ...current,
        attempt: undefined,
        error: '',
        pending: false,
        result,
    })
}

export function holdAttempt(id: string, key: string, error: string) {
    const current = entryFor(id)
    const currentAttempt = current.attempt
    if (!currentAttempt || currentAttempt.key !== key) {
        return
    }

    const failed: Attempt = Object.freeze({
        key: currentAttempt.key,
        body: currentAttempt.body,
        pair: currentAttempt.pair,
        error,
    })
    writeAttempt(id, failed)
    publish(id, {
        ...current,
        attempt: failed,
        error,
        pending: false,
        result: undefined,
    })
}

export function rejectAttempt(id: string, key: string, error: string) {
    const current = entryFor(id)
    if (current.attempt?.key === key) {
        writeAttempt(id)
    }

    publish(id, {
        ...current,
        attempt: undefined,
        error,
        pending: false,
        result: undefined,
    })
}

export function dismissAttempt(id: string, key: string) {
    const current = entryFor(id)
    if (current.pending || current.attempt?.key !== key) {
        return
    }

    writeAttempt(id)
    publish(id, {
        ...current,
        attempt: undefined,
        error: '',
        pending: false,
        result: undefined,
    })
}

export function setPending(id: string, pending: boolean) {
    const current = entryFor(id)
    if (current.pending === pending) {
        return
    }

    publish(id, { ...current, pending })
}

export function setError(id: string, error: string) {
    const current = entryFor(id)
    publish(id, { ...current, error })
}

export function clearFeedback(id: string) {
    const current = entryFor(id)
    let currentAttempt = current.attempt
    if (currentAttempt?.error) {
        currentAttempt = withoutError(currentAttempt)
        writeAttempt(id, currentAttempt)
    }

    if (current.error === '' && !current.result && currentAttempt === current.attempt) {
        return
    }

    publish(id, {
        ...current,
        attempt: currentAttempt,
        error: '',
        result: undefined,
    })
}

export function releaseEntry(id: string) {
    const current = entryFor(id)
    if (current.pending) {
        return
    }

    const error = current.attempt ? current.error : ''
    if (current.result === undefined && current.error === error) {
        return
    }

    publish(id, {
        ...current,
        error,
        result: undefined,
    })
}
