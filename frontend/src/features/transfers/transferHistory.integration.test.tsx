// @vitest-environment jsdom
import { QueryClientProvider, focusManager } from '@tanstack/react-query'
import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { WalletPage } from '@/pages/WalletPage'
import { ApiError } from '@/shared/api/error'
import { catalog, makeAccount, makeClient, stubMedia } from '@/features/accounts/testHelpers'
import type { Transfer, TransferBody } from './types'

const mocks = vi.hoisted(() => ({ request: vi.fn() }))

vi.mock('@/features/auth/session/useAuth', () => ({
    useAuth: () => ({ request: mocks.request, user: { id: '1' } }),
}))

const accounts = [
    makeAccount(),
    makeAccount({
        id: '2',
        asset_id: '2',
        symbol: 'USDT',
        balance: '20',
        reserved: '0',
        available: '20',
    }),
]

interface ApiState {
    history: Transfer[]
    historyGets: number
    postCalls: { idempotencyKey: string; body: TransferBody }[]
    rejectPost: boolean
}

function createTransfer(id: string, key: string, body: TransferBody, rejected: boolean): Transfer {
    return {
        id,
        account_id: body.asset_id,
        asset_id: body.asset_id,
        amount: body.amount,
        direction: body.direction,
        request_key: key,
        status: rejected ? 'REJECTED' : 'COMPLETED',
        created_at: '2026-01-02T03:04:05Z',
        completed_at: rejected ? null : '2026-01-02T03:04:06Z',
    }
}

function installApi(state: ApiState) {
    mocks.request.mockImplementation(async (method, endpoint, options) => {
        if (endpoint === '/accounts') {
            return accounts
        }
        if (endpoint === '/assets') {
            return catalog()
        }
        if (endpoint === '/transfers' && method === 'GET') {
            state.historyGets += 1
            return { items: state.history, next_before: null }
        }
        if (endpoint === '/transfers' && method === 'POST') {
            const { idempotencyKey, body } = options as {
                idempotencyKey: string
                body: TransferBody
            }
            state.postCalls.push({ idempotencyKey, body })
            const transfer = createTransfer(
                String(state.postCalls.length + 100),
                idempotencyKey,
                body,
                state.rejectPost,
            )
            state.history = [transfer, ...state.history]
            if (state.rejectPost) {
                throw new ApiError(422, 'TRANSFER_REJECTED', 'rejected')
            }
            return transfer
        }
        throw new Error(`unexpected ${method} ${endpoint}`)
    })
}

function renderWallet() {
    return render(
        <QueryClientProvider client={makeClient()}>
            <WalletPage />
        </QueryClientProvider>,
    )
}

async function prepareDeposit(user: ReturnType<typeof userEvent.setup>, amount: string) {
    await screen.findByText('USDT')
    await user.click(screen.getByRole('button', { name: 'Пополнить BTC' }))
    const panel = await screen.findByRole('region', { name: 'Пополнение' })
    await within(panel).findByRole('combobox', { name: 'Актив' })
    await user.type(within(panel).getByLabelText('Сумма'), amount)
    await user.click(within(panel).getByRole('button', { name: 'Продолжить' }))
    expect(screen.getByRole('button', { name: 'Подтвердить пополнение' })).toBeDefined()
}

function historyRow(id: string) {
    const button = within(screen.getByRole('region', { name: 'История переводов' })).getByRole(
        'button',
        { name: `Подробности перевода ${id}` },
    )
    const row = button.closest('tr')

    if (!row) {
        throw new Error(`Нет строки перевода ${id}`)
    }

    return row as HTMLTableRowElement
}

const originalScrollIntoView = Object.getOwnPropertyDescriptor(
    HTMLElement.prototype,
    'scrollIntoView',
)

beforeEach(() => {
    mocks.request.mockReset()
    stubMedia(true)
    focusManager.setFocused(true)
    HTMLElement.prototype.scrollIntoView = vi.fn()
    sessionStorage.clear()
})

afterEach(() => {
    cleanup()
    sessionStorage.clear()
    vi.clearAllTimers()
    vi.useRealTimers()
    focusManager.setFocused(undefined)
    if (originalScrollIntoView) {
        Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', originalScrollIntoView)
    } else {
        Reflect.deleteProperty(HTMLElement.prototype, 'scrollIntoView')
    }
})

describe('WalletPage transfer history integration', () => {
    it('adds a completed transfer to history without unmounting or manual refetch', async () => {
        const state: ApiState = {
            history: [],
            historyGets: 0,
            postCalls: [],
            rejectPost: false,
        }
        installApi(state)
        const user = userEvent.setup()
        renderWallet()

        const section = await screen.findByRole('region', { name: 'История переводов' })
        expect(await within(section).findByText('История переводов пуста')).toBeDefined()
        expect(state.historyGets).toBe(1)

        await prepareDeposit(user, '1.5')
        await user.click(screen.getByRole('button', { name: 'Подтвердить пополнение' }))

        expect(await screen.findByText('Пополнение выполнено')).toBeDefined()
        await waitFor(() => {
            expect(state.historyGets).toBe(2)
        })
        await waitFor(() => {
            expect(within(section).getByRole('table', { name: 'История переводов' })).toBeDefined()
        })
        expect(section.isConnected).toBe(true)
        expect(state.postCalls).toHaveLength(1)
        expect(state.postCalls[0]?.body).toEqual({
            asset_id: '1',
            direction: 'DEPOSIT',
            amount: '1.5',
        })

        const row = historyRow('101')
        expect(within(row).getByText('Пополнение')).toBeDefined()
        expect(within(row).getByText('BTC')).toBeDefined()
        expect(within(row).getByText('+1.5')).toBeDefined()
        expect(within(row).getByText('Выполнено')).toBeDefined()
    })

    it('adds a rejected transfer after a confirmed 422 without unmounting or manual refetch', async () => {
        const state: ApiState = {
            history: [],
            historyGets: 0,
            postCalls: [],
            rejectPost: true,
        }
        installApi(state)
        const user = userEvent.setup()
        renderWallet()

        const section = await screen.findByRole('region', { name: 'История переводов' })
        expect(await within(section).findByText('История переводов пуста')).toBeDefined()

        await screen.findByText('USDT')
        await user.click(screen.getByRole('button', { name: 'Вывести USDT' }))
        const panel = await screen.findByRole('region', { name: 'Вывод' })
        const select = (await within(panel).findByRole('combobox', {
            name: 'Счёт',
        })) as HTMLSelectElement
        expect(select.value).toBe('2')
        const input = within(panel).getByLabelText('Сумма')
        await user.type(input, '2')
        await user.click(within(panel).getByRole('button', { name: 'Продолжить' }))
        await user.click(screen.getByRole('button', { name: 'Подтвердить вывод' }))

        expect(await screen.findByText('Сервер отклонил перевод')).toBeDefined()
        await waitFor(() => {
            expect(state.historyGets).toBe(2)
        })
        await waitFor(() => {
            expect(within(section).getByRole('table', { name: 'История переводов' })).toBeDefined()
        })
        expect(section.isConnected).toBe(true)
        expect(state.postCalls).toHaveLength(1)
        expect(state.postCalls[0]?.body).toEqual({
            asset_id: '2',
            direction: 'WITHDRAW',
            amount: '2',
        })

        const row = historyRow('101')
        expect(within(row).getByText('Снятие')).toBeDefined()
        expect(within(row).getByText('USDT')).toBeDefined()
        expect(within(row).getByText('2')).toBeDefined()
        expect(within(row).queryByText('−2')).toBeNull()
        expect(within(row).getByText('Отклонено')).toBeDefined()
    })
})
