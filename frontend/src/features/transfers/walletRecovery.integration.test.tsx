// @vitest-environment jsdom
import { QueryClientProvider, focusManager } from '@tanstack/react-query'
import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { WalletPage } from '@/pages/WalletPage'
import type { TransferBody } from './types'
import { attemptStorageKey } from './recovery'
import {
    catalog,
    emptyTransferHistory,
    makeAccount,
    makeClient,
    stubMedia,
} from '@/features/accounts/testHelpers'

const mocks = vi.hoisted(() => ({ request: vi.fn() }))

vi.mock('@/features/auth/session/useAuth', () => ({
    useAuth: () => ({ request: mocks.request, user: { id: '1' } }),
}))

const owner = '1'
const aKey = '00000000-0000-4000-8000-000000000001'
const bKey = '00000000-0000-4000-8000-000000000002'
const bBody: TransferBody = { asset_id: '2', direction: 'WITHDRAW', amount: '7.5' }

function seedAttempt(key: string, body: TransferBody) {
    sessionStorage.setItem(attemptStorageKey(owner), JSON.stringify({ owner, key, body }))
}

function completed(key: string, body: TransferBody) {
    return {
        id: '7',
        account_id: body.asset_id,
        asset_id: body.asset_id,
        amount: body.amount,
        direction: body.direction,
        request_key: key,
        status: 'COMPLETED',
        created_at: '2026-01-02T03:04:05Z',
        completed_at: '2026-01-02T03:04:06Z',
    }
}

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

function installApi(postCalls: { idempotencyKey: string; body: TransferBody }[]) {
    mocks.request.mockImplementation(async (method, endpoint, options) => {
        if (endpoint === '/accounts') {
            return accounts
        }
        if (endpoint === '/assets') {
            return catalog()
        }
        if (endpoint === '/transfers' && method === 'GET') {
            return emptyTransferHistory()
        }
        if (endpoint === '/transfers' && method === 'POST') {
            const { idempotencyKey, body } = options as {
                idempotencyKey: string
                body: TransferBody
            }
            postCalls.push({ idempotencyKey, body })
            return completed(idempotencyKey, body)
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

function expectRecoveryB() {
    const recovery = screen.getByRole('region', { name: 'Восстановление перевода' })
    expect(within(recovery).getByRole('alert').textContent).toContain('мог быть уже проведён')
    expect(within(recovery).getByText('Вывод')).toBeDefined()
    expect(within(recovery).getByText('USDT')).toBeDefined()
    expect(within(recovery).getByText('7.5 USDT')).toBeDefined()
    expect(within(recovery).getByText(bKey)).toBeDefined()
    expect(screen.queryByRole('region', { name: 'Пополнение' })).toBeNull()
    expect(screen.queryByRole('group', { name: 'Подтверждение операции' })).toBeNull()
    return recovery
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
    vi.restoreAllMocks()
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

describe('WalletPage transfer recovery integration', () => {
    it('removes panel A when stored B appears before submit and retries B exactly', async () => {
        const postCalls: { idempotencyKey: string; body: TransferBody }[] = []
        installApi(postCalls)
        const user = userEvent.setup()
        renderWallet()

        await prepareDeposit(user, '3')
        // Другая вкладка сохраняет попытку B после открытия панели A.
        seedAttempt(bKey, bBody)

        await user.click(screen.getByRole('button', { name: 'Подтвердить пополнение' }))

        await waitFor(() => {
            expect(screen.queryByRole('region', { name: 'Пополнение' })).toBeNull()
        })
        expect(postCalls).toHaveLength(0)
        const recovery = expectRecoveryB()

        await user.click(within(recovery).getByRole('button', { name: 'Повторить ту же операцию' }))

        await waitFor(() => {
            expect(postCalls).toHaveLength(1)
        })
        expect(postCalls[0]).toEqual({ idempotencyKey: bKey, body: bBody })
        expect(await screen.findByText('Вывод выполнен')).toBeDefined()
        expect(screen.queryByRole('region', { name: 'Восстановление перевода' })).toBeNull()
        expect(screen.queryByRole('region', { name: 'Пополнение' })).toBeNull()
        expect(screen.queryByRole('group', { name: 'Подтверждение операции' })).toBeNull()
        expect(screen.queryByLabelText('Сумма')).toBeNull()
        expect(sessionStorage.getItem(attemptStorageKey(owner))).toBeNull()
    })

    it('removes panel A and shows stored B after a storage write error when rechecking', async () => {
        const postCalls: { idempotencyKey: string; body: TransferBody }[] = []
        installApi(postCalls)
        const user = userEvent.setup()
        renderWallet()

        await prepareDeposit(user, '3')
        const setItem = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
            throw new DOMException('quota', 'QuotaExceededError')
        })

        await user.click(screen.getByRole('button', { name: 'Подтвердить пополнение' }))

        const recheck = await screen.findByRole('button', { name: 'Проверить снова' })
        expect(screen.getByRole('region', { name: 'Пополнение' })).toBeDefined()
        expect(postCalls).toHaveLength(0)
        expect(screen.getByLabelText('Сумма').closest('fieldset')?.disabled).toBe(true)

        setItem.mockRestore()
        seedAttempt(bKey, bBody)
        await user.click(recheck)

        await waitFor(() => {
            expect(screen.queryByRole('region', { name: 'Пополнение' })).toBeNull()
        })
        const recovery = expectRecoveryB()
        expect(postCalls).toHaveLength(0)

        await user.click(within(recovery).getByRole('button', { name: 'Повторить ту же операцию' }))

        await waitFor(() => {
            expect(postCalls).toHaveLength(1)
        })
        expect(postCalls[0]).toEqual({ idempotencyKey: bKey, body: bBody })
        expect(await screen.findByText('Вывод выполнен')).toBeDefined()
        expect(screen.queryByRole('region', { name: 'Пополнение' })).toBeNull()
        expect(screen.queryByRole('group', { name: 'Подтверждение операции' })).toBeNull()
        expect(screen.queryByLabelText('Сумма')).toBeNull()
        expect(sessionStorage.getItem(attemptStorageKey(owner))).toBeNull()
    })

    it('does not overwrite restored B on retry and resolves storage conflicts via recheck', async () => {
        const postCalls: { idempotencyKey: string; body: TransferBody }[] = []
        installApi(postCalls)
        seedAttempt(bKey, bBody)
        const user = userEvent.setup()
        renderWallet()

        await screen.findByRole('table', { name: 'Балансы активов' })
        let recovery = await screen.findByRole('region', {
            name: 'Восстановление перевода',
        })
        expect(within(recovery).getByText(bKey)).toBeDefined()

        // Во время повтора в хранилище появляется другая попытка A.
        const aBody: TransferBody = { asset_id: '2', direction: 'WITHDRAW', amount: '9' }
        seedAttempt(aKey, aBody)
        await user.click(within(recovery).getByRole('button', { name: 'Повторить ту же операцию' }))

        expect(postCalls).toHaveLength(0)
        expect(
            screen.getByText(
                'Обнаружена другая сохранённая попытка перевода. Новые переводы недоступны. Проверьте историю переводов или обратитесь к администратору.',
            ),
        ).toBeDefined()
        recovery = screen.getByRole('region', { name: 'Восстановление перевода' })
        expect(within(recovery).getByText(bKey)).toBeDefined()
        expect(within(recovery).getByText('7.5 USDT')).toBeDefined()
        const blockedRetry = within(recovery).getByRole('button', {
            name: 'Повторить ту же операцию',
        })
        expect(blockedRetry.hasAttribute('disabled')).toBe(true)
        expect(screen.getByRole('button', { name: 'Пополнить BTC' }).hasAttribute('disabled')).toBe(
            true,
        )

        // Повторная проверка при чужой записи A не подменяет восстановленный снимок B.
        const recheck = screen.getByRole('button', { name: 'Проверить снова' })
        expect(recheck.hasAttribute('disabled')).toBe(false)
        await user.click(recheck)
        expect(postCalls).toHaveLength(0)
        expect(
            within(screen.getByRole('region', { name: 'Восстановление перевода' })).getByText(bKey),
        ).toBeDefined()

        // Когда в хранилище снова B, повторная проверка снимает блокировку и retry отправляет B.
        seedAttempt(bKey, bBody)
        await user.click(screen.getByRole('button', { name: 'Проверить снова' }))
        const retry = await within(
            screen.getByRole('region', { name: 'Восстановление перевода' }),
        ).findByRole('button', { name: 'Повторить ту же операцию' })
        await waitFor(() => {
            expect(retry.hasAttribute('disabled')).toBe(false)
        })
        await user.click(retry)

        await waitFor(() => {
            expect(postCalls).toHaveLength(1)
        })
        expect(postCalls[0]).toEqual({ idempotencyKey: bKey, body: bBody })
        expect(await screen.findByText('Вывод выполнен')).toBeDefined()
        expect(sessionStorage.getItem(attemptStorageKey(owner))).toBeNull()
    })
})
