// @vitest-environment jsdom
import { QueryClient, QueryClientProvider, focusManager } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { marketKeys } from '@/features/market/hooks/queries'
import type { Account } from '@/features/accounts/types'
import { ApiError } from '@/shared/api/error'
import type { TransferMode } from './types'
import { TransferPanel } from './components/TransferPanel'
import {
    assets,
    catalog,
    makeAccount,
    makeClient,
    makeTransfer,
    type TransferController,
} from '@/features/accounts/testHelpers'

const mocks = vi.hoisted(() => ({ request: vi.fn() }))

vi.mock('@/features/auth/session/useAuth', () => ({
    useAuth: () => ({ request: mocks.request, user: { id: '1' } }),
}))

interface PanelProps {
    mode: TransferMode
    accounts: Account[]
    initialAssetId: string
    transfer: TransferController
}

function setupPanel(overrides: Partial<PanelProps> & { client?: QueryClient } = {}) {
    const { client = makeClient(), ...initial } = overrides
    const onClose = vi.fn()
    let props: PanelProps = {
        mode: 'DEPOSIT',
        accounts: [],
        initialAssetId: '',
        transfer: makeTransfer(),
        ...initial,
    }
    const ui = () => (
        <QueryClientProvider client={client}>
            <TransferPanel id="wallet-transfer-panel" {...props} onClose={onClose} />
        </QueryClientProvider>
    )
    const view = render(ui())

    function rerender(next: Partial<PanelProps> = {}) {
        props = { ...props, ...next }
        view.rerender(ui())
    }

    return {
        ...view,
        client,
        onClose,
        rerender,
        get transferProps() {
            return props
        },
    }
}

async function fillWithdraw(
    user: ReturnType<typeof userEvent.setup>,
    amount: string,
    assetId = '2',
) {
    const select = screen.getByRole('combobox', { name: 'Счёт' })
    await user.selectOptions(select, assetId)
    const input = screen.getByLabelText('Сумма')
    await user.type(input, amount)
    await user.click(screen.getByRole('button', { name: 'Продолжить' }))
}

const originalScrollIntoView = Object.getOwnPropertyDescriptor(
    HTMLElement.prototype,
    'scrollIntoView',
)

beforeEach(() => {
    mocks.request.mockReset()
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

describe('TransferPanel asset loading', () => {
    it('loads all asset pages before showing deposit options', async () => {
        let assetCalls = 0
        mocks.request.mockImplementation(async (method, endpoint, options) => {
            if (endpoint === '/assets') {
                assetCalls += 1
                const after = (options as { query?: { after?: string } } | undefined)?.query?.after
                if (!after) {
                    return { items: assets.slice(0, 1), next_after: '1' }
                }
                expect(after).toBe('1')
                return { items: assets.slice(1), next_after: null }
            }
            throw new Error(`unexpected ${method} ${endpoint}`)
        })
        setupPanel()

        expect(screen.getByText('Загрузка активов…')).toBeDefined()
        const select = await screen.findByRole('combobox', { name: 'Актив' })
        expect(within(select).getByRole('option', { name: 'ETH — Ethereum' })).toBeDefined()
        expect(assetCalls).toBe(2)
        expect(screen.getByLabelText('Сумма')).toBeDefined()
    })

    it('handles asset loading and errors on retry and resets a missing selected asset', async () => {
        let failAssets!: (error: unknown) => void
        const firstAssets = new Promise((_, reject) => {
            failAssets = reject
        })
        let finishRetry!: (value: unknown) => void
        const retryAssets = new Promise((resolve) => {
            finishRetry = resolve
        })
        let assetCalls = 0
        mocks.request.mockImplementation(async (method, endpoint) => {
            if (endpoint === '/assets') {
                assetCalls += 1
                if (assetCalls === 1) {
                    return firstAssets
                }
                if (assetCalls === 2) {
                    return retryAssets
                }
                return { items: assets.slice(1), next_after: null }
            }
            throw new Error(`unexpected ${method} ${endpoint}`)
        })
        const user = userEvent.setup()
        setupPanel({ initialAssetId: '1' })

        expect(screen.getByText('Загрузка активов…')).toBeDefined()

        await act(async () => {
            failAssets(new ApiError(503, 'DB_UNAVAILABLE', 'unavailable'))
        })

        expect(await screen.findByText('Не удалось загрузить активы')).toBeDefined()
        const retry = screen.getByRole('button', { name: 'Повторить' })
        await user.click(retry)
        await waitFor(() => {
            expect(retry.hasAttribute('disabled')).toBe(true)
        })
        expect(retry.textContent).toBe('Загрузка…')

        await act(async () => {
            finishRetry({ items: assets.slice(1), next_after: null })
        })
        const select = (await screen.findByRole('combobox', {
            name: 'Актив',
        })) as HTMLSelectElement
        expect(select.value).toBe('')
        expect(within(select).queryByRole('option', { name: /BTC/ })).toBeNull()
    })

    it('warns when the asset list refresh fails and keeps the current selection', async () => {
        let assetCalls = 0
        mocks.request.mockImplementation(async (method, endpoint) => {
            if (endpoint === '/assets') {
                assetCalls += 1
                if (assetCalls === 1) {
                    return catalog()
                }
                throw new ApiError(503, 'DB_UNAVAILABLE', 'unavailable')
            }
            throw new Error(`unexpected ${method} ${endpoint}`)
        })
        setupPanel({ initialAssetId: '1' })
        const select = (await screen.findByRole('combobox', {
            name: 'Актив',
        })) as HTMLSelectElement
        expect(select.value).toBe('1')

        await act(async () => {
            focusManager.setFocused(false)
            focusManager.setFocused(true)
        })

        expect(
            await screen.findByText(
                'Не удалось обновить список активов. Показаны последние известные данные.',
            ),
        ).toBeDefined()
        expect(select.value).toBe('1')
        expect(assetCalls).toBe(2)
    })

    it('keeps the selected deposit asset while a cached catalog is being refreshed', async () => {
        let finishAssets!: (value: unknown) => void
        const pendingAssets = new Promise((resolve) => {
            finishAssets = resolve
        })
        mocks.request.mockImplementation(async (method, endpoint) => {
            if (endpoint === '/assets') {
                return pendingAssets
            }
            throw new Error(`unexpected ${method} ${endpoint}`)
        })
        const client = makeClient()
        client.setQueryData(marketKeys.assets(), assets.slice(1, 2))
        const user = userEvent.setup()
        setupPanel({ initialAssetId: '1', client })

        const select = (await screen.findByRole('combobox', {
            name: 'Актив',
        })) as HTMLSelectElement
        await waitFor(() => {
            expect(mocks.request).toHaveBeenCalledWith('GET', '/assets', expect.anything())
        })
        expect(within(select).queryByRole('option', { name: /BTC/ })).toBeNull()

        await act(async () => {
            finishAssets(catalog())
        })

        await waitFor(() => {
            expect(within(select).getByRole('option', { name: 'BTC — Bitcoin' })).toBeDefined()
        })
        expect(select.value).toBe('1')

        await user.selectOptions(select, '3')
        expect(select.value).toBe('3')
        expect(mocks.request).toHaveBeenCalledTimes(1)
    })

    it('keeps the deposit selection on refresh error and clears it after a refresh without the asset', async () => {
        let assetCalls = 0
        mocks.request.mockImplementation(async (method, endpoint) => {
            if (endpoint === '/assets') {
                assetCalls += 1
                if (assetCalls === 1) {
                    throw new ApiError(503, 'DB_UNAVAILABLE', 'unavailable')
                }
                if (assetCalls === 2) {
                    return catalog()
                }
                return { items: assets.slice(1, 2), next_after: null }
            }
            throw new Error(`unexpected ${method} ${endpoint}`)
        })
        const client = makeClient()
        client.setQueryData(marketKeys.assets(), assets.slice(1, 2))
        setupPanel({ initialAssetId: '1', client })

        const select = (await screen.findByRole('combobox', {
            name: 'Актив',
        })) as HTMLSelectElement
        expect(
            await screen.findByText(
                'Не удалось обновить список активов. Показаны последние известные данные.',
            ),
        ).toBeDefined()
        expect(within(select).queryByRole('option', { name: /BTC/ })).toBeNull()

        await act(async () => {
            focusManager.setFocused(false)
            focusManager.setFocused(true)
        })
        await waitFor(() => {
            expect(assetCalls).toBe(2)
        })
        await waitFor(() => {
            expect(within(select).getByRole('option', { name: 'BTC — Bitcoin' })).toBeDefined()
        })
        expect(select.value).toBe('1')

        await act(async () => {
            focusManager.setFocused(false)
            focusManager.setFocused(true)
        })
        await waitFor(() => {
            expect(assetCalls).toBe(3)
        })
        await waitFor(() => {
            expect(within(select).queryByRole('option', { name: /BTC/ })).toBeNull()
        })
        expect(select.value).toBe('')
    })

    it('clears a selected deposit asset when it disappears from the refreshed list', async () => {
        const lists = [catalog(), { items: assets.slice(1), next_after: null }, catalog()]
        let assetCalls = 0
        mocks.request.mockImplementation(async (method, endpoint) => {
            if (endpoint === '/assets') {
                const index = Math.min(assetCalls, lists.length - 1)
                assetCalls += 1
                return lists[index]
            }
            throw new Error(`unexpected ${method} ${endpoint}`)
        })
        setupPanel({ initialAssetId: '1' })

        const select = (await screen.findByRole('combobox', {
            name: 'Актив',
        })) as HTMLSelectElement
        expect(select.value).toBe('1')

        await act(async () => {
            focusManager.setFocused(false)
            focusManager.setFocused(true)
        })
        await waitFor(() => {
            expect(assetCalls).toBe(2)
        })
        await waitFor(() => {
            expect(select.value).toBe('')
        })

        await act(async () => {
            focusManager.setFocused(false)
            focusManager.setFocused(true)
        })
        await waitFor(() => {
            expect(assetCalls).toBe(3)
        })
        expect(await within(select).findByRole('option', { name: /BTC/ })).toBeDefined()
        expect(select.value).toBe('')
    })

    it('limits withdrawal to own accounts while loading catalog precision metadata', async () => {
        const accounts = [
            makeAccount(),
            makeAccount({
                id: '2',
                asset_id: '2',
                symbol: 'USDT',
                balance: '20',
                reserved: '5',
                available: '15',
            }),
        ]
        mocks.request.mockImplementation(async (method, endpoint) => {
            if (endpoint === '/assets') {
                return catalog()
            }
            throw new Error(`unexpected ${method} ${endpoint}`)
        })
        const view = setupPanel({ mode: 'WITHDRAW', accounts, initialAssetId: '2' })
        const select = screen.getByRole('combobox', { name: 'Счёт' }) as HTMLSelectElement
        expect(select.value).toBe('2')
        expect(within(select).queryByRole('option', { name: /ETH/ })).toBeNull()
        expect(within(select).getByRole('option', { name: 'BTC' })).toBeDefined()
        await waitFor(() => {
            expect(mocks.request).toHaveBeenCalledWith('GET', '/assets', expect.anything())
        })

        view.rerender({ accounts: [makeAccount()] })
        await waitFor(() => {
            expect(select.value).toBe('')
        })
        view.rerender({ accounts })
        expect(within(select).getByRole('option', { name: 'USDT' })).toBeDefined()
        expect(select.value).toBe('')
    })
})

describe('TransferPanel form', () => {
    it('offers any catalog asset for deposit and uses a decimal text amount field', async () => {
        mocks.request.mockResolvedValueOnce(catalog())
        const user = userEvent.setup()
        setupPanel()

        const select = (await screen.findByRole('combobox', {
            name: 'Актив',
        })) as HTMLSelectElement
        expect(within(select).getByRole('option', { name: 'ETH — Ethereum' })).toBeDefined()
        await user.selectOptions(select, '3')
        expect(select.value).toBe('3')

        const input = screen.getByLabelText('Сумма') as HTMLInputElement
        expect(input.tagName).toBe('INPUT')
        expect(input.getAttribute('type')).toBeNull()
        expect(input.getAttribute('inputmode')).toBe('decimal')
        expect(input.className).toContain('text-base')
        expect(input.className).toContain('sm:text-sm')
    })

    it('validates the asset and a positive amount and keeps the form editable after errors', async () => {
        mocks.request.mockResolvedValueOnce(catalog())
        const user = userEvent.setup()
        setupPanel()

        const select = (await screen.findByRole('combobox', {
            name: 'Актив',
        })) as HTMLSelectElement
        const input = screen.getByLabelText('Сумма') as HTMLInputElement
        await user.type(input, '5')
        await user.click(screen.getByRole('button', { name: 'Продолжить' }))
        expect(select.getAttribute('aria-invalid')).toBe('true')
        expect(screen.queryByRole('button', { name: 'Подтвердить пополнение' })).toBeNull()

        await user.selectOptions(select, '1')
        await user.clear(input)
        await user.type(input, '0')
        await user.click(screen.getByRole('button', { name: 'Продолжить' }))
        expect(input.getAttribute('aria-invalid')).toBe('true')
        expect(screen.queryByRole('button', { name: 'Подтвердить пополнение' })).toBeNull()

        await user.clear(input)
        await user.type(input, '2.5')
        await user.click(screen.getByRole('button', { name: 'Продолжить' }))
        expect(screen.getByRole('button', { name: 'Подтвердить пополнение' })).toBeDefined()
    })

    it('shows exact available for withdrawal and fills the maximum as an exact string', async () => {
        mocks.request.mockResolvedValueOnce(
            catalog(assets.map((asset) => (asset.id === '2' ? { ...asset, decimals: 20 } : asset))),
        )
        const available = '0.12345678901234567890'
        const accounts = [
            makeAccount({
                id: '2',
                asset_id: '2',
                symbol: 'USDT',
                balance: '1',
                reserved: '0.87654321098765432110',
                available,
            }),
        ]
        const transfer = makeTransfer()
        const user = userEvent.setup()
        setupPanel({ mode: 'WITHDRAW', accounts, initialAssetId: '2', transfer })

        expect(screen.getByText('Доступно')).toBeDefined()
        expect(screen.getByText(/0\.1234567890123456789/)).toBeDefined()
        await user.click(screen.getByRole('button', { name: 'Максимум' }))
        const input = screen.getByLabelText('Сумма') as HTMLInputElement
        expect(input.value).toBe(available)

        await user.click(screen.getByRole('button', { name: 'Продолжить' }))
        const confirm = screen.getByRole('group', { name: 'Подтверждение операции' })
        expect(within(confirm).getByText(`${available} USDT`)).toBeDefined()
        await user.click(screen.getByRole('button', { name: 'Подтвердить вывод' }))
        expect(transfer.submit).toHaveBeenCalledWith({
            asset_id: '2',
            direction: 'WITHDRAW',
            amount: available,
        })
    })

    it('rejects a withdrawal above the available amount and accepts an exact maximum', async () => {
        mocks.request.mockResolvedValueOnce(
            catalog(assets.map((asset) => (asset.id === '2' ? { ...asset, decimals: 20 } : asset))),
        )
        const accounts = [
            makeAccount({
                id: '2',
                asset_id: '2',
                symbol: 'USDT',
                balance: '15',
                reserved: '0',
                available: '15',
            }),
        ]
        const user = userEvent.setup()
        setupPanel({ mode: 'WITHDRAW', accounts, initialAssetId: '2' })

        await fillWithdraw(user, '15.00000000000000000001')
        const input = screen.getByLabelText('Сумма') as HTMLInputElement
        expect(input.getAttribute('aria-invalid')).toBe('true')
        expect(screen.queryByRole('button', { name: 'Подтвердить вывод' })).toBeNull()

        fireEvent.change(input, { target: { value: '15' } })
        await user.click(screen.getByRole('button', { name: 'Продолжить' }))
        expect(screen.getByRole('button', { name: 'Подтвердить вывод' })).toBeDefined()
    })

    it('shows explicit confirmation with direction, symbol and amount, and goes back with values', async () => {
        mocks.request.mockResolvedValueOnce(catalog())
        const accounts = [
            makeAccount({
                id: '2',
                asset_id: '2',
                symbol: 'USDT',
                balance: '20',
                reserved: '5',
                available: '15',
            }),
        ]
        const transfer = makeTransfer()
        const user = userEvent.setup()
        setupPanel({ mode: 'WITHDRAW', accounts, initialAssetId: '2', transfer })

        await fillWithdraw(user, '5')
        const confirm = screen.getByRole('group', { name: 'Подтверждение операции' })
        expect(within(confirm).getByText('Направление')).toBeDefined()
        expect(within(confirm).getByText('Вывод')).toBeDefined()
        expect(within(confirm).getByText('Актив')).toBeDefined()
        expect(within(confirm).getByText('USDT')).toBeDefined()
        expect(within(confirm).getByText('Сумма')).toBeDefined()
        expect(within(confirm).getByText('5 USDT')).toBeDefined()
        expect(transfer.submit).not.toHaveBeenCalled()

        await user.click(screen.getByRole('button', { name: 'Назад' }))
        expect(screen.queryByRole('group', { name: 'Подтверждение операции' })).toBeNull()
        expect((screen.getByLabelText('Сумма') as HTMLInputElement).value).toBe('5')
        expect((screen.getByRole('combobox', { name: 'Счёт' }) as HTMLSelectElement).value).toBe(
            '2',
        )

        await user.click(screen.getByRole('button', { name: 'Продолжить' }))
        await user.click(screen.getByRole('button', { name: 'Подтвердить вывод' }))
        expect(transfer.submit).toHaveBeenCalledWith({
            asset_id: '2',
            direction: 'WITHDRAW',
            amount: '5',
        })
    })

    it('confirms a deposit with explicit direction, symbol and amount', async () => {
        mocks.request.mockResolvedValueOnce(catalog())
        const transfer = makeTransfer()
        const user = userEvent.setup()
        setupPanel({ initialAssetId: '3', transfer })

        await screen.findByRole('combobox', { name: 'Актив' })
        const input = screen.getByLabelText('Сумма')
        await user.type(input, '0.75')
        await user.click(screen.getByRole('button', { name: 'Продолжить' }))
        const confirm = screen.getByRole('group', { name: 'Подтверждение операции' })
        expect(within(confirm).getByText('Пополнение')).toBeDefined()
        expect(within(confirm).getByText('ETH')).toBeDefined()
        expect(within(confirm).getByText('0.75 ETH')).toBeDefined()
        await user.click(screen.getByRole('button', { name: 'Подтвердить пополнение' }))
        expect(transfer.submit).toHaveBeenCalledWith({
            asset_id: '3',
            direction: 'DEPOSIT',
            amount: '0.75',
        })
    })

    it('locks closing and resubmission while pending, shows the result message and resets on success', async () => {
        mocks.request.mockResolvedValueOnce(catalog())
        const accounts = [
            makeAccount({
                id: '2',
                asset_id: '2',
                symbol: 'USDT',
                balance: '20',
                reserved: '5',
                available: '15',
            }),
        ]
        const transfer = makeTransfer()
        const user = userEvent.setup()
        const view = setupPanel({ mode: 'WITHDRAW', accounts, initialAssetId: '2', transfer })

        await fillWithdraw(user, '5')
        await user.click(screen.getByRole('button', { name: 'Подтвердить вывод' }))
        expect(transfer.submit).toHaveBeenCalledTimes(1)

        view.rerender({ transfer: { ...transfer, status: 'pending', message: '' } })
        expect(screen.getByRole('button', { name: 'Закрыть' }).hasAttribute('disabled')).toBe(true)
        expect(screen.getByRole('button', { name: 'Назад' }).hasAttribute('disabled')).toBe(true)
        expect(screen.getByRole('button', { name: 'Отправка…' }).hasAttribute('disabled')).toBe(
            true,
        )
        await user.click(screen.getByRole('button', { name: 'Отправка…' }))
        expect(transfer.submit).toHaveBeenCalledTimes(1)
        expect(view.onClose).not.toHaveBeenCalled()

        view.rerender({ transfer: { ...transfer, status: 'success', message: 'Вывод выполнен' } })
        expect(await screen.findByText('Вывод выполнен')).toBeDefined()
        await waitFor(() => {
            expect((screen.getByLabelText('Сумма') as HTMLInputElement).value).toBe('')
        })
        expect(screen.queryByRole('group', { name: 'Подтверждение операции' })).toBeNull()
        expect((screen.getByRole('combobox', { name: 'Счёт' }) as HTMLSelectElement).value).toBe(
            '2',
        )
    })

    it('shows an error message after a rejected operation and clears it when the form changes', async () => {
        mocks.request.mockResolvedValueOnce(catalog())
        const accounts = [
            makeAccount({
                id: '2',
                asset_id: '2',
                symbol: 'USDT',
                balance: '20',
                reserved: '5',
                available: '15',
            }),
        ]
        const transfer = makeTransfer()
        const user = userEvent.setup()
        const view = setupPanel({ mode: 'WITHDRAW', accounts, initialAssetId: '2', transfer })

        await fillWithdraw(user, '5')
        await user.click(screen.getByRole('button', { name: 'Подтвердить вывод' }))
        view.rerender({
            transfer: { ...transfer, status: 'error', message: 'Недостаточно доступных средств' },
        })

        expect(await screen.findByRole('alert')).toBeDefined()
        expect(screen.getByText('Недостаточно доступных средств')).toBeDefined()
        const input = screen.getByLabelText('Сумма') as HTMLInputElement
        expect(input.value).toBe('5')

        await user.type(input, '2')
        expect(transfer.clear).toHaveBeenCalled()
    })

    it('warns on an unknown result and retries the same operation without a new submit', async () => {
        mocks.request.mockResolvedValueOnce(catalog())
        const accounts = [
            makeAccount({
                id: '2',
                asset_id: '2',
                symbol: 'USDT',
                balance: '20',
                reserved: '5',
                available: '15',
            }),
        ]
        const transfer = makeTransfer()
        const user = userEvent.setup()
        const view = setupPanel({ mode: 'WITHDRAW', accounts, initialAssetId: '2', transfer })

        await fillWithdraw(user, '5')
        await user.click(screen.getByRole('button', { name: 'Подтвердить вывод' }))
        view.rerender({
            transfer: {
                ...transfer,
                status: 'unknown',
                message: 'Результат неизвестен. Повторите ту же операцию.',
            },
        })

        expect(await screen.findByRole('alert')).toBeDefined()
        expect(screen.getByText('Результат неизвестен. Повторите ту же операцию.')).toBeDefined()
        expect(screen.queryByRole('button', { name: 'Подтвердить вывод' })).toBeNull()
        expect(screen.getByRole('button', { name: 'Закрыть' }).hasAttribute('disabled')).toBe(true)
        expect(screen.queryByRole('region', { name: 'Восстановление перевода' })).toBeNull()

        await user.click(screen.getByRole('button', { name: 'Повторить ту же операцию' }))
        expect(transfer.retry).toHaveBeenCalledTimes(1)
        expect(transfer.submit).toHaveBeenCalledTimes(1)
    })

    it('blocks the confirmation retry action on any storage error', async () => {
        mocks.request.mockResolvedValueOnce(catalog())
        const accounts = [
            makeAccount({
                id: '2',
                asset_id: '2',
                symbol: 'USDT',
                balance: '20',
                reserved: '5',
                available: '15',
            }),
        ]
        const transfer = makeTransfer()
        const user = userEvent.setup()
        const view = setupPanel({ mode: 'WITHDRAW', accounts, initialAssetId: '2', transfer })

        await fillWithdraw(user, '5')
        await user.click(screen.getByRole('button', { name: 'Подтвердить вывод' }))
        view.rerender({
            transfer: {
                ...transfer,
                status: 'unknown',
                message: 'Результат неизвестен. Повторите ту же операцию.',
                storageError: 'Обнаружена другая сохранённая попытка перевода.',
            },
        })

        const retry = screen.getByRole('button', { name: 'Повторить ту же операцию' })
        expect(retry.hasAttribute('disabled')).toBe(true)
        await user.click(retry)
        expect(transfer.retry).not.toHaveBeenCalled()
        expect(screen.getByRole('button', { name: 'Закрыть' }).hasAttribute('disabled')).toBe(true)
        expect(view.container.querySelector('form')?.getAttribute('aria-busy') ?? null).not.toBe(
            'true',
        )
    })

    it('marks the form aria-busy only while the operation is pending', async () => {
        mocks.request.mockResolvedValueOnce(catalog())
        const transfer = makeTransfer({ storageError: 'Хранилище недоступно' })
        const view = setupPanel({ initialAssetId: '1', transfer })

        const form = view.container.querySelector('form')
        expect(form?.getAttribute('aria-busy')).toBe('false')

        const restored = {
            key: 'restored-key',
            body: { asset_id: '1', direction: 'DEPOSIT', amount: '5' },
        } as const
        view.rerender({
            transfer: {
                ...makeTransfer(),
                status: 'unknown',
                message: 'Результат неизвестен.',
                restored,
                storageError: '',
            },
        })
        expect(view.container.querySelector('form')?.getAttribute('aria-busy')).toBe('false')

        view.rerender({
            transfer: {
                ...makeTransfer(),
                status: 'pending',
                message: '',
                restored: null,
                storageError: '',
            },
        })
        expect(view.container.querySelector('form')?.getAttribute('aria-busy')).toBe('true')
    })

    it('re-checks account availability at confirmation after polling', async () => {
        mocks.request.mockResolvedValueOnce(catalog())
        const accounts = [
            makeAccount({
                id: '2',
                asset_id: '2',
                symbol: 'USDT',
                balance: '20',
                reserved: '5',
                available: '15',
            }),
        ]
        const transfer = makeTransfer()
        const user = userEvent.setup()
        const view = setupPanel({ mode: 'WITHDRAW', accounts, initialAssetId: '2', transfer })

        await fillWithdraw(user, '10')
        expect(screen.getByRole('button', { name: 'Подтвердить вывод' })).toBeDefined()

        view.rerender({
            accounts: [
                makeAccount({
                    id: '2',
                    asset_id: '2',
                    symbol: 'USDT',
                    balance: '10',
                    reserved: '5',
                    available: '5',
                }),
            ],
        })
        await user.click(screen.getByRole('button', { name: 'Подтвердить вывод' }))

        expect(transfer.submit).not.toHaveBeenCalled()
        expect(screen.getByText('Сумма превышает доступный остаток')).toBeDefined()
        expect((screen.getByLabelText('Сумма') as HTMLInputElement).value).toBe('10')
        expect(
            (screen.getByLabelText('Сумма') as HTMLInputElement).getAttribute('aria-invalid'),
        ).toBe('true')
    })

    it('re-checks that the selected account still exists at confirmation', async () => {
        mocks.request.mockResolvedValueOnce(catalog())
        const accounts = [
            makeAccount(),
            makeAccount({
                id: '2',
                asset_id: '2',
                symbol: 'USDT',
                balance: '20',
                reserved: '5',
                available: '15',
            }),
        ]
        const transfer = makeTransfer()
        const user = userEvent.setup()
        const view = setupPanel({ mode: 'WITHDRAW', accounts, initialAssetId: '2', transfer })

        await fillWithdraw(user, '5')
        view.rerender({ accounts: [makeAccount()] })
        await user.click(screen.getByRole('button', { name: 'Подтвердить вывод' }))

        expect(transfer.submit).not.toHaveBeenCalled()
        expect(screen.getByText('Счёт больше недоступен. Выберите другой счёт.')).toBeDefined()
        expect((screen.getByRole('combobox', { name: 'Счёт' }) as HTMLSelectElement).value).toBe('')
    })

    it('re-checks that the selected deposit asset still exists at confirmation', async () => {
        mocks.request.mockResolvedValue(catalog())
        const transfer = makeTransfer()
        const user = userEvent.setup()
        const view = setupPanel({ initialAssetId: '1', transfer })

        await screen.findByRole('combobox', { name: 'Актив' })
        await user.type(screen.getByLabelText('Сумма'), '1')
        await user.click(screen.getByRole('button', { name: 'Продолжить' }))

        await act(async () => {
            view.client.setQueryData(marketKeys.assets(), assets.slice(1))
        })
        await user.click(screen.getByRole('button', { name: 'Подтвердить пополнение' }))

        expect(transfer.submit).not.toHaveBeenCalled()
        expect(screen.getByText('Актив больше недоступен. Выберите другой актив.')).toBeDefined()
        expect((screen.getByRole('combobox', { name: 'Актив' }) as HTMLSelectElement).value).toBe(
            '',
        )
    })
})

describe('TransferPanel precision', () => {
    it('applies the selected deposit asset decimals and updates them when the asset changes', async () => {
        mocks.request.mockResolvedValueOnce(catalog())
        const transfer = makeTransfer()
        const user = userEvent.setup()
        setupPanel({ initialAssetId: '1', transfer })

        const select = (await screen.findByRole('combobox', {
            name: 'Актив',
        })) as HTMLSelectElement
        const input = screen.getByLabelText('Сумма') as HTMLInputElement
        await user.type(input, '0.123456789')
        await user.click(screen.getByRole('button', { name: 'Продолжить' }))

        expect(input.getAttribute('aria-invalid')).toBe('true')
        expect(screen.getByText('Сумма должна иметь не более 8 знаков после запятой')).toBeDefined()
        expect(screen.queryByRole('button', { name: 'Подтвердить пополнение' })).toBeNull()

        await user.selectOptions(select, '3')
        await user.click(screen.getByRole('button', { name: 'Продолжить' }))
        expect(screen.getByRole('button', { name: 'Подтвердить пополнение' })).toBeDefined()
    })

    it('blocks a deposit without precision metadata and never submits it', async () => {
        mocks.request.mockResolvedValueOnce({
            items: [{ id: '1', symbol: 'BTC', name: 'Bitcoin' }],
            next_after: null,
        })
        const transfer = makeTransfer()
        const user = userEvent.setup()
        setupPanel({ initialAssetId: '1', transfer })

        await screen.findByRole('combobox', { name: 'Актив' })
        expect(screen.getByText('Нет данных о точности выбранного актива.')).toBeDefined()
        await user.type(screen.getByLabelText('Сумма'), '1')
        const submit = screen.getByRole('button', { name: 'Продолжить' })
        expect(submit.hasAttribute('disabled')).toBe(true)
        await user.click(submit)
        expect(screen.queryByRole('button', { name: 'Подтвердить пополнение' })).toBeNull()
        expect(transfer.submit).not.toHaveBeenCalled()
    })

    it('applies account asset decimals and switches precision with the selected account', async () => {
        mocks.request.mockResolvedValueOnce(catalog())
        const accounts = [
            makeAccount({
                id: '1',
                asset_id: '1',
                symbol: 'BTC',
                balance: '10',
                reserved: '0',
                available: '10',
            }),
            makeAccount({
                id: '2',
                asset_id: '2',
                symbol: 'USDT',
                balance: '10',
                reserved: '0',
                available: '10',
            }),
        ]
        const transfer = makeTransfer()
        const user = userEvent.setup()
        setupPanel({ mode: 'WITHDRAW', accounts, initialAssetId: '2', transfer })

        await waitFor(() => {
            expect(
                screen.getByRole('button', { name: 'Продолжить' }).hasAttribute('disabled'),
            ).toBe(false)
        })
        const select = screen.getByRole('combobox', { name: 'Счёт' }) as HTMLSelectElement
        const input = screen.getByLabelText('Сумма') as HTMLInputElement
        await user.type(input, '0.1234567')
        await user.click(screen.getByRole('button', { name: 'Продолжить' }))

        expect(input.getAttribute('aria-invalid')).toBe('true')
        expect(screen.getByText('Сумма должна иметь не более 6 знаков после запятой')).toBeDefined()
        expect(screen.queryByRole('button', { name: 'Подтвердить вывод' })).toBeNull()

        await user.selectOptions(select, '1')
        await user.click(screen.getByRole('button', { name: 'Продолжить' }))
        expect(screen.getByRole('button', { name: 'Подтвердить вывод' })).toBeDefined()
    })

    it('handles catalog loading and errors for withdrawal metadata and retries', async () => {
        let finishRetry!: (value: unknown) => void
        const retryAssets = new Promise((resolve) => {
            finishRetry = resolve
        })
        let assetCalls = 0
        mocks.request.mockImplementation(async (method, endpoint) => {
            if (endpoint === '/assets') {
                assetCalls += 1
                if (assetCalls === 1) {
                    throw new ApiError(503, 'DB_UNAVAILABLE', 'unavailable')
                }
                if (assetCalls === 2) {
                    return retryAssets
                }
                return catalog()
            }
            throw new Error(`unexpected ${method} ${endpoint}`)
        })
        const accounts = [
            makeAccount({
                id: '2',
                asset_id: '2',
                symbol: 'USDT',
                balance: '15',
                reserved: '0',
                available: '15',
            }),
        ]
        const user = userEvent.setup()
        setupPanel({ mode: 'WITHDRAW', accounts, initialAssetId: '2' })

        expect(await screen.findByText('Не удалось загрузить активы')).toBeDefined()
        expect((screen.getByRole('combobox', { name: 'Счёт' }) as HTMLSelectElement).value).toBe(
            '2',
        )
        expect(screen.getByRole('button', { name: 'Продолжить' }).hasAttribute('disabled')).toBe(
            true,
        )

        const retry = screen.getByRole('button', { name: 'Повторить' })
        await user.click(retry)
        await waitFor(() => {
            expect(retry.hasAttribute('disabled')).toBe(true)
        })
        expect(retry.textContent).toBe('Загрузка…')

        await act(async () => {
            finishRetry(catalog())
        })
        await waitFor(() => {
            expect(
                screen.getByRole('button', { name: 'Продолжить' }).hasAttribute('disabled'),
            ).toBe(false)
        })
    })

    it('blocks withdrawal when catalog has no precision data for the account asset', async () => {
        mocks.request.mockResolvedValueOnce({
            items: assets.map((asset) =>
                asset.id === '2' ? { id: asset.id, symbol: asset.symbol, name: asset.name } : asset,
            ),
            next_after: null,
        })
        const accounts = [
            makeAccount({
                id: '2',
                asset_id: '2',
                symbol: 'USDT',
                balance: '15',
                reserved: '0',
                available: '15',
            }),
        ]
        setupPanel({ mode: 'WITHDRAW', accounts, initialAssetId: '2' })

        expect(await screen.findByText('Нет данных о точности выбранного актива.')).toBeDefined()
        expect(screen.getByRole('button', { name: 'Продолжить' }).hasAttribute('disabled')).toBe(
            true,
        )
    })

    it('uses the latest catalog decimals when confirming a withdrawal', async () => {
        mocks.request.mockResolvedValueOnce(catalog())
        const accounts = [
            makeAccount({
                id: '1',
                asset_id: '1',
                symbol: 'BTC',
                balance: '10',
                reserved: '0',
                available: '10',
            }),
        ]
        const transfer = makeTransfer()
        const user = userEvent.setup()
        const view = setupPanel({ mode: 'WITHDRAW', accounts, initialAssetId: '1', transfer })

        await waitFor(() => {
            expect(
                screen.getByRole('button', { name: 'Продолжить' }).hasAttribute('disabled'),
            ).toBe(false)
        })
        await user.type(screen.getByLabelText('Сумма'), '0.12345678')
        await user.click(screen.getByRole('button', { name: 'Продолжить' }))
        expect(screen.getByRole('button', { name: 'Подтвердить вывод' })).toBeDefined()

        await act(async () => {
            view.client.setQueryData(marketKeys.assets(), [
                { ...assets[0]!, decimals: 4 },
                ...assets.slice(1),
            ])
        })
        await user.click(screen.getByRole('button', { name: 'Подтвердить вывод' }))

        expect(transfer.submit).not.toHaveBeenCalled()
        expect(screen.getByText('Сумма должна иметь не более 4 знаков после запятой')).toBeDefined()
        expect(
            (screen.getByLabelText('Сумма') as HTMLInputElement).getAttribute('aria-invalid'),
        ).toBe('true')
    })

    it('does not send a deposit if precision metadata disappears before confirmation', async () => {
        mocks.request.mockResolvedValue(catalog())
        const transfer = makeTransfer()
        const user = userEvent.setup()
        const view = setupPanel({ initialAssetId: '1', transfer })

        await screen.findByRole('combobox', { name: 'Актив' })
        await user.type(screen.getByLabelText('Сумма'), '1')
        await user.click(screen.getByRole('button', { name: 'Продолжить' }))
        expect(screen.getByRole('button', { name: 'Подтвердить пополнение' })).toBeDefined()

        await act(async () => {
            view.client.setQueryData(marketKeys.assets(), [
                { ...assets[0]!, decimals: undefined },
                ...assets.slice(1),
            ])
        })
        await user.click(screen.getByRole('button', { name: 'Подтвердить пополнение' }))

        expect(transfer.submit).not.toHaveBeenCalled()
        expect(
            screen.getAllByText('Нет данных о точности выбранного актива.').length,
        ).toBeGreaterThan(0)
    })

    it('allows retrying an unknown deposit after its asset disappears from the catalog', async () => {
        mocks.request.mockResolvedValue(catalog())
        const transfer = makeTransfer()
        const user = userEvent.setup()
        const view = setupPanel({ initialAssetId: '1', transfer })

        await screen.findByRole('combobox', { name: 'Актив' })
        await user.type(screen.getByLabelText('Сумма'), '1')
        await user.click(screen.getByRole('button', { name: 'Продолжить' }))
        expect(screen.getByRole('group', { name: 'Подтверждение операции' })).toBeDefined()

        await act(async () => {
            view.client.setQueryData(marketKeys.assets(), assets.slice(1))
        })
        view.rerender({
            transfer: {
                ...transfer,
                status: 'unknown',
                message: 'Результат неизвестен. Повторите ту же операцию.',
            },
        })

        expect(
            await screen.findByText('Результат неизвестен. Повторите ту же операцию.'),
        ).toBeDefined()
        const retry = screen.getByRole('button', { name: 'Повторить ту же операцию' })
        expect(retry.hasAttribute('disabled')).toBe(false)
        await user.click(retry)
        expect(transfer.retry).toHaveBeenCalledTimes(1)
        expect(transfer.submit).not.toHaveBeenCalled()
    })
})

describe('TransferPanel recovery blocking', () => {
    it('blocks new transfer controls when storage is unavailable', async () => {
        mocks.request.mockResolvedValueOnce(catalog())
        const transfer = makeTransfer({ storageError: 'Хранилище недоступно' })
        const user = userEvent.setup()
        setupPanel({ initialAssetId: '1', transfer })

        const select = (await screen.findByRole('combobox', {
            name: 'Актив',
        })) as HTMLSelectElement
        const amount = screen.getByLabelText('Сумма') as HTMLInputElement
        const next = screen.getByRole('button', { name: 'Продолжить' })
        expect(select.closest('fieldset')?.disabled).toBe(true)
        expect(amount.closest('fieldset')?.disabled).toBe(true)
        expect(next.hasAttribute('disabled')).toBe(true)

        await user.click(next)
        expect(transfer.submit).not.toHaveBeenCalled()
        expect(screen.queryByRole('group', { name: 'Подтверждение операции' })).toBeNull()
    })

    it('blocks a new transfer while a restored operation exists', async () => {
        mocks.request.mockResolvedValueOnce(catalog())
        const transfer = makeTransfer({
            status: 'unknown',
            message: 'Результат перевода неизвестен.',
            restored: {
                key: 'restored-key',
                body: { asset_id: '1', direction: 'DEPOSIT', amount: '5' },
            },
        })
        setupPanel({ initialAssetId: '1', transfer })

        const select = (await screen.findByRole('combobox', {
            name: 'Актив',
        })) as HTMLSelectElement
        expect(select.closest('fieldset')?.disabled).toBe(true)
        expect(screen.getByLabelText('Сумма').closest('fieldset')?.disabled).toBe(true)
        expect(screen.getByRole('button', { name: 'Продолжить' }).hasAttribute('disabled')).toBe(
            true,
        )
        expect(screen.getByRole('button', { name: 'Закрыть' }).hasAttribute('disabled')).toBe(true)
    })
})
