import { QueryClient } from '@tanstack/react-query'
import { vi } from 'vitest'
import type { useTransfer } from '@/features/transfers/hooks/useTransfer'
import type { TransferBody } from '@/features/transfers/types'
import type { Account } from './types'

export interface TestAsset {
    id: string
    symbol: string
    name: string
    decimals?: number
}

export function makeAccount(overrides: Partial<Account> = {}): Account {
    return {
        id: '1',
        asset_id: '1',
        symbol: 'BTC',
        blocked: false,
        balance: '1',
        reserved: '0',
        available: '0.5',
        ...overrides,
    }
}

export const assets: TestAsset[] = [
    { id: '1', symbol: 'BTC', name: 'Bitcoin', decimals: 8 },
    { id: '2', symbol: 'USDT', name: 'Tether', decimals: 6 },
    { id: '3', symbol: 'ETH', name: 'Ethereum', decimals: 18 },
]

export function catalog(items: TestAsset[] = assets) {
    return { items, next_after: null }
}

export function emptyTransferHistory() {
    return { items: [], next_before: null }
}

export function stubMedia(desktop = true) {
    vi.stubGlobal('matchMedia', (query: string) => ({
        matches: desktop && query === '(min-width: 48rem)',
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
    }))
}

export function makeClient() {
    return new QueryClient({
        defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    })
}

export function requestByEndpoint(
    request: ReturnType<typeof vi.fn>,
    handlers: Record<string, (options?: { query?: { after?: string } }) => unknown>,
) {
    request.mockImplementation(async (method, endpoint, options) => {
        const handler = handlers[endpoint]
        if (!handler) {
            throw new Error(`unexpected ${method} ${endpoint}`)
        }

        return handler(options)
    })
}

export type TransferController = ReturnType<typeof useTransfer> & {
    restored: Readonly<{ key: string; body: Readonly<TransferBody> }> | null
    storageError: string
    recheckStorage: () => void
}

export function makeTransfer(overrides: Partial<TransferController> = {}): TransferController {
    return {
        status: 'idle',
        message: '',
        submit: vi.fn(async () => {}),
        retry: vi.fn(async () => {}),
        clear: vi.fn(),
        restored: null,
        storageError: '',
        recheckStorage: vi.fn(),
        ...overrides,
    }
}
