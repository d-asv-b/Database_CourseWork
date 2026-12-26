// @vitest-environment jsdom
import { QueryClientProvider, focusManager } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { WalletPage } from '@/pages/WalletPage'
import { ApiError } from '@/shared/api/error'
import type { TransferBody } from '@/features/transfers/types'
import type { Account } from './types'
import {
    catalog,
    emptyTransferHistory,
    makeAccount,
    makeClient,
    requestByEndpoint,
    stubMedia,
} from './testHelpers'

const mocks = vi.hoisted(() => ({ request: vi.fn() }))

vi.mock('@/features/auth/session/useAuth', () => ({
    useAuth: () => ({ request: mocks.request, user: { id: '1' } }),
}))

type TransferStatus = 'idle' | 'pending' | 'success' | 'error' | 'unknown'
type RestoredTransfer = Readonly<{ key: string; body: Readonly<TransferBody> }>

const transferMock = vi.hoisted(() => ({
    calls: 0,
    submitted: [] as TransferBody[],
    submitCalls: 0,
    retryCalls: 0,
    clearCalls: 0,
    recheckCalls: 0,
    state: { status: 'idle' as TransferStatus, message: '' },
    restored: null as RestoredTransfer | null,
    storageError: '',
    set: null as null | ((status: TransferStatus, message?: string) => void),
    publish: null as null | (() => void),
    submitImpl: null as null | ((body: TransferBody) => Promise<void>),
    retryImpl: null as null | (() => Promise<void>),
}))

vi.mock('@/features/transfers/hooks/useTransfer', async () => {
    const { useCallback, useRef, useState } = await import('react')
    return {
        useTransfer: () => {
            const counted = useRef(false)
            if (!counted.current) {
                counted.current = true
                transferMock.calls += 1
            }
            const [state, setState] = useState({
                status: transferMock.state.status,
                message: transferMock.state.message,
                restored: transferMock.restored,
                storageError: transferMock.storageError,
            })
            const sync = () => {
                setState({
                    status: transferMock.state.status,
                    message: transferMock.state.message,
                    restored: transferMock.restored,
                    storageError: transferMock.storageError,
                })
            }
            transferMock.publish = sync
            transferMock.set = (status, message = '') => {
                transferMock.state = { status, message }
                sync()
            }
            const submit = useCallback(async (body: TransferBody) => {
                transferMock.submitCalls += 1
                transferMock.submitted.push(body)
                transferMock.set?.('pending', '')
                await transferMock.submitImpl?.(body)
            }, [])
            const retry = useCallback(async () => {
                transferMock.retryCalls += 1
                transferMock.set?.('pending', '')
                await transferMock.retryImpl?.()
            }, [])
            const clear = useCallback(() => {
                transferMock.clearCalls += 1
                transferMock.set?.('idle', '')
            }, [])
            const recheckStorage = useCallback(() => {
                transferMock.recheckCalls += 1
            }, [])
            return { ...state, submit, retry, clear, recheckStorage }
        },
    }
})

function stubRequest(handlers: Parameters<typeof requestByEndpoint>[1]) {
    requestByEndpoint(mocks.request, {
        '/transfers': () => emptyTransferHistory(),
        ...handlers,
    })
}

function renderWallet(client = makeClient()) {
    return {
        client,
        ...render(
            <QueryClientProvider client={client}>
                <WalletPage />
            </QueryClientProvider>,
        ),
    }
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
    transferMock.calls = 0
    transferMock.submitted = []
    transferMock.submitCalls = 0
    transferMock.retryCalls = 0
    transferMock.clearCalls = 0
    transferMock.recheckCalls = 0
    transferMock.state = { status: 'idle', message: '' }
    transferMock.restored = null
    transferMock.storageError = ''
    transferMock.set = null
    transferMock.publish = null
    transferMock.submitImpl = null
    transferMock.retryImpl = null
    sessionStorage.clear()
})

afterEach(() => {
    cleanup()
    sessionStorage.clear()
    vi.clearAllTimers()
    vi.useRealTimers()
    focusManager.setFocused(undefined)
    vi.unstubAllGlobals()
    if (originalScrollIntoView) {
        Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', originalScrollIntoView)
    } else {
        Reflect.deleteProperty(HTMLElement.prototype, 'scrollIntoView')
    }
})

describe('WalletPage', () => {
    it('shows loading and then an empty wallet with an available deposit action', async () => {
        let finish!: (accounts: Account[]) => void
        const pending = new Promise<Account[]>((resolve) => {
            finish = resolve
        })
        mocks.request.mockImplementation(async (method, endpoint) => {
            if (endpoint === '/transfers') {
                return emptyTransferHistory()
            }
            if (endpoint === '/accounts') {
                return pending
            }
            throw new Error(`unexpected ${method} ${endpoint}`)
        })
        renderWallet()

        expect(screen.getByText('Загрузка балансов…')).toBeDefined()
        const withdraw = screen.getByRole('button', { name: 'Вывести' })
        expect(withdraw.hasAttribute('disabled')).toBe(true)
        expect(withdraw.getAttribute('title')).toBeNull()

        await act(async () => {
            finish([])
        })

        expect(await screen.findByText('В кошельке пока нет активов')).toBeDefined()
        expect(withdraw.getAttribute('title')).toBe('Нет счетов для вывода')
        expect(
            screen.getByRole('button', { name: 'Пополнить кошелёк' }).hasAttribute('disabled'),
        ).toBe(false)
    })

    it('does not claim that there are no accounts while loading or after a load error', async () => {
        let fail!: (error: unknown) => void
        const pending = new Promise<Account[]>((_, reject) => {
            fail = reject
        })
        mocks.request.mockImplementation(async (method, endpoint) => {
            if (endpoint === '/transfers') {
                return emptyTransferHistory()
            }
            if (endpoint === '/accounts') {
                return pending
            }
            throw new Error(`unexpected ${method} ${endpoint}`)
        })
        renderWallet()

        const withdraw = screen.getByRole('button', { name: 'Вывести' })
        expect(withdraw.hasAttribute('disabled')).toBe(true)
        expect(withdraw.getAttribute('title')).toBeNull()

        await act(async () => {
            fail(new ApiError(503, 'DB_UNAVAILABLE', 'unavailable'))
        })

        expect(await screen.findByText('Не удалось загрузить балансы')).toBeDefined()
        expect(withdraw.hasAttribute('disabled')).toBe(true)
        expect(withdraw.getAttribute('title')).toBeNull()
    })

    it('shows a retryable load error and blocks retry while loading', async () => {
        let finish!: (accounts: Account[]) => void
        const retry = new Promise<Account[]>((resolve) => {
            finish = resolve
        })
        let accountsCalls = 0
        mocks.request.mockImplementation(async (method, endpoint) => {
            if (endpoint === '/transfers') {
                return emptyTransferHistory()
            }
            if (endpoint === '/accounts') {
                accountsCalls += 1
                if (accountsCalls === 1) {
                    throw new ApiError(503, 'DB_UNAVAILABLE', 'unavailable')
                }
                return retry
            }
            throw new Error(`unexpected ${method} ${endpoint}`)
        })
        const user = userEvent.setup()
        renderWallet()

        const alert = await screen.findByRole('alert')
        expect(alert.textContent).toContain('Не удалось загрузить балансы')

        const button = screen.getByRole('button', { name: 'Повторить' })
        await user.click(button)
        await waitFor(() => {
            expect(button.hasAttribute('disabled')).toBe(true)
        })
        expect(button.textContent).toBe('Загрузка…')

        await act(async () => {
            finish([makeAccount()])
        })
        expect(await screen.findByText('BTC')).toBeDefined()
    })

    it('updates balances after the next poll without a flashing refresh indicator', async () => {
        vi.useFakeTimers()
        let finish!: (accounts: Account[]) => void
        const second = new Promise<Account[]>((resolve) => {
            finish = resolve
        })
        let accountsCalls = 0
        mocks.request.mockImplementation(async (method, endpoint) => {
            if (endpoint === '/transfers') {
                return emptyTransferHistory()
            }
            if (endpoint === '/accounts') {
                accountsCalls += 1
                if (accountsCalls === 1) {
                    return [makeAccount({ balance: '1', reserved: '0', available: '0.5' })]
                }
                return second
            }
            throw new Error(`unexpected ${method} ${endpoint}`)
        })

        renderWallet()
        await act(async () => {
            await vi.advanceTimersByTimeAsync(0)
        })
        expect(screen.getByText('1')).toBeDefined()
        expect(screen.getByText('0.5')).toBeDefined()

        await act(async () => {
            await vi.advanceTimersByTimeAsync(5001)
        })
        expect(screen.queryByText('Обновление…')).toBeNull()
        expect(screen.getByText('1')).toBeDefined()

        await act(async () => {
            finish([makeAccount({ balance: '2.5', reserved: '0', available: '2.25' })])
            await vi.advanceTimersByTimeAsync(0)
        })

        expect(screen.getByText('2.5')).toBeDefined()
        expect(screen.getByText('2.25')).toBeDefined()
        expect(screen.queryByText('0.5')).toBeNull()
        expect(screen.queryByText('Обновление…')).toBeNull()
        expect(
            mocks.request.mock.calls.filter(([, endpoint]) => endpoint === '/accounts'),
        ).toHaveLength(2)
        expect(
            mocks.request.mock.calls.filter(([, endpoint]) => endpoint === '/transfers'),
        ).toHaveLength(1)
    })

    it('keeps the last balances and warns when a background refresh fails', async () => {
        vi.useFakeTimers()
        let accountsCalls = 0
        mocks.request.mockImplementation(async (method, endpoint) => {
            if (endpoint === '/transfers') {
                return emptyTransferHistory()
            }
            if (endpoint === '/accounts') {
                accountsCalls += 1
                if (accountsCalls === 1) {
                    return [makeAccount({ balance: '10', reserved: '0', available: '9' })]
                }
                throw new ApiError(503, 'DB_UNAVAILABLE', 'unavailable')
            }
            throw new Error(`unexpected ${method} ${endpoint}`)
        })

        renderWallet()
        await act(async () => {
            await vi.advanceTimersByTimeAsync(0)
        })
        expect(screen.getByText('10')).toBeDefined()

        await act(async () => {
            await vi.advanceTimersByTimeAsync(5001)
        })

        expect(screen.getByText('10')).toBeDefined()
        expect(screen.getByText('9')).toBeDefined()
        expect(screen.getByRole('alert').textContent).toContain('Не удалось обновить балансы')
    })

    it('opens the deposit panel from an empty wallet and lets a new user select an asset', async () => {
        stubRequest({
            '/accounts': () => [],
            '/assets': () => catalog(),
        })
        const user = userEvent.setup()
        renderWallet()

        await screen.findByText('В кошельке пока нет активов')
        await user.click(screen.getByRole('button', { name: 'Пополнить кошелёк' }))

        const panel = screen.getByRole('region', { name: 'Пополнение' })
        expect(document.activeElement).toBe(panel)
        expect(within(panel).getByLabelText('Сумма')).toBeDefined()
        expect(within(panel).queryByRole('spinbutton')).toBeNull()
        const select = await within(panel).findByRole('combobox', { name: 'Актив' })
        expect(select.className).toContain('text-base')
        expect(select.className).toContain('sm:text-sm')
        expect(within(select).getByRole('option', { name: 'ETH — Ethereum' })).toBeDefined()

        await user.selectOptions(select, '3')
        expect((select as HTMLSelectElement).value).toBe('3')
        expect(mocks.request).toHaveBeenCalledWith('GET', '/assets', expect.anything())
    })

    it('moves focus to the panel on open and returns it to the trigger on close', async () => {
        stubRequest({
            '/accounts': () => [makeAccount()],
            '/assets': () => catalog(),
        })
        const user = userEvent.setup()
        renderWallet()

        await screen.findByText('BTC')
        const trigger = screen.getByRole('button', { name: 'Пополнить BTC' })
        await user.click(trigger)

        const panel = screen.getByRole('region', { name: 'Пополнение' })
        expect(document.activeElement).toBe(panel)
        expect(HTMLElement.prototype.scrollIntoView).toHaveBeenCalled()

        await user.click(within(panel).getByRole('button', { name: 'Закрыть' }))
        expect(screen.queryByRole('region', { name: 'Пополнение' })).toBeNull()
        expect(document.activeElement).toBe(trigger)
    })

    it('marks only the matching trigger as expanded and links it to the panel', async () => {
        stubRequest({
            '/accounts': () => [makeAccount()],
            '/assets': () => catalog(),
        })
        const user = userEvent.setup()
        renderWallet()

        await screen.findByText('BTC')
        const triggers = ['Пополнить', 'Вывести', 'Пополнить BTC', 'Вывести BTC'].map((name) =>
            screen.getByRole('button', { name }),
        )
        const expectExpanded = (open: HTMLElement | null, panelId: string | null) => {
            for (const trigger of triggers) {
                expect(trigger.getAttribute('aria-expanded')).toBe(String(trigger === open))
                expect(trigger.getAttribute('aria-controls')).toBe(
                    trigger === open ? panelId : null,
                )
            }
        }
        expectExpanded(null, null)

        for (const trigger of triggers) {
            await user.click(trigger)
            const panel = screen.getByRole('region', { name: /Пополнение|Вывод/ })
            expect(panel.id).not.toBe('')
            expectExpanded(trigger, panel.id)
            await user.click(screen.getByRole('button', { name: 'Закрыть' }))
        }
        expectExpanded(null, null)
    })

    it('re-selects the row asset when the same row action is clicked again', async () => {
        stubRequest({
            '/accounts': () => [
                makeAccount(),
                makeAccount({ id: '2', asset_id: '2', symbol: 'USDT' }),
            ],
            '/assets': () => catalog(),
        })
        const user = userEvent.setup()
        renderWallet()

        await screen.findByText('USDT')
        const trigger = screen.getByRole('button', { name: 'Пополнить BTC' })
        await user.click(trigger)
        const panel = screen.getByRole('region', { name: 'Пополнение' })
        const select = (await within(panel).findByRole('combobox', {
            name: 'Актив',
        })) as HTMLSelectElement
        expect(select.value).toBe('1')

        await user.selectOptions(select, '2')
        expect(select.value).toBe('2')

        await user.click(trigger)
        const reopened = screen.getByRole('region', { name: 'Пополнение' })
        const next = (await within(reopened).findByRole('combobox', {
            name: 'Актив',
        })) as HTMLSelectElement
        expect(next.value).toBe('1')
        expect(screen.getAllByRole('region', { name: 'Пополнение' })).toHaveLength(1)
    })

    it('limits withdrawal to own accounts and preselects the asset from a row', async () => {
        stubRequest({
            '/accounts': () => [
                makeAccount(),
                makeAccount({
                    id: '2',
                    asset_id: '2',
                    symbol: 'USDT',
                    balance: '20',
                    reserved: '5',
                    available: '15',
                }),
            ],
            '/assets': () => catalog(),
        })
        const user = userEvent.setup()
        renderWallet()

        await screen.findByText('USDT')
        const usdt = screen.getByText('USDT').closest('tr') as HTMLTableRowElement
        await user.click(within(usdt).getByRole('button', { name: 'Вывести USDT' }))

        const panel = screen.getByRole('region', { name: 'Вывод' })
        const select = within(panel).getByRole('combobox', { name: 'Счёт' }) as HTMLSelectElement
        expect(select.value).toBe('2')
        expect(select.className).toContain('text-base')
        expect(select.className).toContain('sm:text-sm')
        expect(within(select).queryByRole('option', { name: /ETH/ })).toBeNull()
        expect(within(select).getAllByRole('option')).toHaveLength(3)
        expect(within(panel).getByLabelText('Сумма')).toBeDefined()
        expect(within(panel).queryByRole('spinbutton')).toBeNull()
        expect(within(panel).getByText('Доступно')).toBeDefined()
        expect(within(panel).getByRole('button', { name: 'Максимум' })).toBeDefined()
        expect(mocks.request.mock.calls.some(([method]) => method !== 'GET')).toBe(false)
    })

    it('clears a selected account when it disappears after a poll', async () => {
        vi.useFakeTimers()
        let poll = 0
        mocks.request.mockImplementation(async (method, endpoint) => {
            if (endpoint === '/accounts') {
                poll += 1
                if (poll === 2) {
                    return [makeAccount()]
                }
                return [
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
            }
            if (endpoint === '/assets') {
                return catalog()
            }
            if (endpoint === '/transfers') {
                return emptyTransferHistory()
            }
            throw new Error(`unexpected ${method} ${endpoint}`)
        })

        renderWallet()
        await act(async () => {
            await vi.advanceTimersByTimeAsync(0)
        })
        expect(screen.getByText('USDT')).toBeDefined()

        fireEvent.click(screen.getByRole('button', { name: 'Вывести USDT' }))
        const panel = screen.getByRole('region', { name: 'Вывод' })
        const select = within(panel).getByRole('combobox', { name: 'Счёт' }) as HTMLSelectElement
        expect(select.value).toBe('2')

        await act(async () => {
            await vi.advanceTimersByTimeAsync(5001)
        })
        expect(select.value).toBe('')

        await act(async () => {
            await vi.advanceTimersByTimeAsync(5001)
        })
        expect(within(select).getByRole('option', { name: 'USDT' })).toBeDefined()
        expect(select.value).toBe('')
    })

    it('creates the transfer controller once and clears feedback on close and on a new operation', async () => {
        stubRequest({
            '/accounts': () => [
                makeAccount(),
                makeAccount({
                    id: '2',
                    asset_id: '2',
                    symbol: 'USDT',
                    balance: '20',
                    reserved: '5',
                    available: '15',
                }),
            ],
            '/assets': () => catalog(),
        })
        const user = userEvent.setup()
        renderWallet()

        await screen.findByText('USDT')
        expect(transferMock.calls).toBe(1)

        await user.click(screen.getByRole('button', { name: 'Пополнить BTC' }))
        const panel = await screen.findByRole('region', { name: 'Пополнение' })
        expect(transferMock.clearCalls).toBe(1)
        await user.click(within(panel).getByRole('button', { name: 'Закрыть' }))
        expect(transferMock.clearCalls).toBe(2)

        await user.click(screen.getByRole('button', { name: 'Вывести USDT' }))
        expect(screen.getByRole('region', { name: 'Вывод' })).toBeDefined()
        expect(transferMock.calls).toBe(1)
        expect(transferMock.clearCalls).toBe(3)
    })

    it('blocks closing and switching the operation while pending or unknown', async () => {
        stubRequest({
            '/accounts': () => [
                makeAccount(),
                makeAccount({
                    id: '2',
                    asset_id: '2',
                    symbol: 'USDT',
                    balance: '20',
                    reserved: '5',
                    available: '15',
                }),
            ],
            '/assets': () => catalog(),
        })
        const user = userEvent.setup()
        renderWallet()

        await screen.findByText('USDT')
        const trigger = screen.getByRole('button', { name: 'Пополнить BTC' })
        await user.click(trigger)
        const panel = await screen.findByRole('region', { name: 'Пополнение' })
        await within(panel).findByRole('combobox', { name: 'Актив' })

        for (const status of ['pending', 'unknown'] as const) {
            act(() => {
                transferMock.set?.(status, status === 'unknown' ? 'Результат неизвестен' : '')
            })
            expect(screen.getByRole('button', { name: 'Закрыть' }).hasAttribute('disabled')).toBe(
                true,
            )
            const withdraw = screen.getByRole('button', { name: 'Вывести USDT' })
            expect(withdraw.hasAttribute('disabled')).toBe(true)
            expect(trigger.hasAttribute('disabled')).toBe(true)

            fireEvent.click(withdraw)
            fireEvent.click(screen.getByRole('button', { name: 'Закрыть' }))
            expect(screen.getByRole('region', { name: 'Пополнение' })).toBeDefined()
            expect(screen.queryByRole('region', { name: 'Вывод' })).toBeNull()
            expect(screen.queryByRole('region', { name: 'Восстановление перевода' })).toBeNull()
        }

        act(() => {
            transferMock.set?.('success', 'Пополнение выполнено')
        })
        expect(screen.getByRole('button', { name: 'Закрыть' }).hasAttribute('disabled')).toBe(false)
        expect(screen.getByRole('button', { name: 'Вывести USDT' }).hasAttribute('disabled')).toBe(
            false,
        )
        await user.click(screen.getByRole('button', { name: 'Закрыть' }))
        expect(screen.queryByRole('region', { name: 'Пополнение' })).toBeNull()
    })

    it('shows a restored transfer without an open panel and retries the same operation', async () => {
        stubRequest({
            '/accounts': () => [makeAccount()],
            '/assets': () => catalog(),
        })
        transferMock.restored = {
            key: 'restored-key',
            body: { asset_id: '1', direction: 'DEPOSIT', amount: '10.5' },
        }
        transferMock.state = {
            status: 'unknown',
            message: 'Результат перевода неизвестен. Повторите операцию с тем же ключом.',
        }
        const user = userEvent.setup()
        renderWallet()

        await screen.findByRole('table', { name: 'Балансы активов' })
        const recovery = screen.getByRole('region', { name: 'Восстановление перевода' })
        expect(within(recovery).getByRole('alert').textContent).toContain('мог быть уже проведён')
        expect(within(recovery).getByText('Пополнение')).toBeDefined()
        expect(within(recovery).getByText('10.5 BTC')).toBeDefined()
        expect(within(recovery).getByText('restored-key')).toBeDefined()
        expect(within(recovery).queryByRole('textbox')).toBeNull()
        expect(within(recovery).queryByRole('combobox')).toBeNull()
        expect(within(recovery).queryByRole('button', { name: /Закрыть|Отмена/ })).toBeNull()
        expect(screen.getByRole('button', { name: 'Пополнить' }).hasAttribute('disabled')).toBe(
            true,
        )
        expect(screen.getByRole('button', { name: 'Вывести' }).hasAttribute('disabled')).toBe(true)
        expect(screen.getByRole('button', { name: 'Пополнить BTC' }).hasAttribute('disabled')).toBe(
            true,
        )
        expect(screen.getByRole('button', { name: 'Вывести BTC' }).hasAttribute('disabled')).toBe(
            true,
        )
        expect(transferMock.retryCalls).toBe(0)

        const retry = within(recovery).getByRole('button', {
            name: 'Повторить ту же операцию',
        })
        await user.click(retry)

        expect(transferMock.retryCalls).toBe(1)
        expect(transferMock.submitCalls).toBe(0)
        expect(retry.hasAttribute('disabled')).toBe(true)
        expect(screen.getByRole('region', { name: 'Восстановление перевода' })).toBeDefined()
        expect(transferMock.restored).not.toBeNull()

        act(() => {
            transferMock.restored = null
            transferMock.set?.('success', 'Пополнение выполнено')
        })

        expect(await screen.findByText('Пополнение выполнено')).toBeDefined()
        expect(screen.queryByRole('region', { name: 'Восстановление перевода' })).toBeNull()
    })

    it('shows a rejected restored transfer result without an open panel', async () => {
        stubRequest({
            '/accounts': () => [makeAccount()],
            '/assets': () => catalog(),
        })
        transferMock.restored = {
            key: 'rejected-key',
            body: { asset_id: '1', direction: 'WITHDRAW', amount: '2' },
        }
        transferMock.state = { status: 'unknown', message: '' }
        renderWallet()

        await screen.findByRole('table', { name: 'Балансы активов' })
        expect(screen.getByRole('region', { name: 'Восстановление перевода' })).toBeDefined()

        act(() => {
            transferMock.restored = null
            transferMock.set?.('error', 'Сервер отклонил перевод')
        })

        expect(await screen.findByText('Сервер отклонил перевод')).toBeDefined()
        expect(screen.queryByRole('region', { name: 'Восстановление перевода' })).toBeNull()
    })

    it('renders a restored transfer without accounts and falls back to the asset id', async () => {
        mocks.request.mockImplementation(async (_method, endpoint) => {
            if (endpoint === '/transfers') {
                return emptyTransferHistory()
            }
            throw new ApiError(503, 'DB_UNAVAILABLE', 'unavailable')
        })
        transferMock.restored = {
            key: 'fallback-key',
            body: { asset_id: '77', direction: 'WITHDRAW', amount: '2' },
        }
        transferMock.state = { status: 'unknown', message: '' }
        renderWallet()

        const recovery = await screen.findByRole('region', {
            name: 'Восстановление перевода',
        })
        expect(within(recovery).getByText('Вывод')).toBeDefined()
        expect(within(recovery).getByText('77')).toBeDefined()
        expect(within(recovery).getByText('2 77')).toBeDefined()
        expect(within(recovery).getByText('fallback-key')).toBeDefined()
        expect(screen.getByRole('button', { name: 'Пополнить' }).hasAttribute('disabled')).toBe(
            true,
        )
        expect(mocks.request.mock.calls.some(([method]) => method !== 'GET')).toBe(false)
    })

    it('shows a storage error and rechecks it while blocking new transfers', async () => {
        stubRequest({
            '/accounts': () => [makeAccount()],
            '/assets': () => catalog(),
        })
        transferMock.storageError = 'Не удалось прочитать сохранённый перевод'
        const user = userEvent.setup()
        renderWallet()

        await screen.findByText('BTC')
        expect(screen.getByText('Не удалось прочитать сохранённый перевод')).toBeDefined()
        await user.click(screen.getByRole('button', { name: 'Проверить снова' }))
        expect(transferMock.recheckCalls).toBe(1)

        const triggers = ['Пополнить', 'Вывести', 'Пополнить BTC', 'Вывести BTC'].map((name) =>
            screen.getByRole('button', { name }),
        )
        for (const trigger of triggers) {
            expect(trigger.hasAttribute('disabled')).toBe(true)
            fireEvent.click(trigger)
        }
        expect(screen.queryByRole('region', { name: /Пополнение|Вывод/ })).toBeNull()
        expect(transferMock.submitCalls).toBe(0)
    })

    it('blocks the empty wallet deposit action on a storage error', async () => {
        stubRequest({
            '/accounts': () => [],
            '/assets': () => catalog(),
        })
        transferMock.storageError = 'Хранилище недоступно'
        renderWallet()

        await screen.findByText('В кошельке пока нет активов')
        expect(screen.getByText('Хранилище недоступно')).toBeDefined()
        expect(
            screen.getByRole('button', { name: 'Пополнить кошелёк' }).hasAttribute('disabled'),
        ).toBe(true)
    })

    it('removes an open panel and shows only the restored attempt with no draft after finish', async () => {
        stubRequest({
            '/accounts': () => [
                makeAccount(),
                makeAccount({
                    id: '2',
                    asset_id: '2',
                    symbol: 'USDT',
                    balance: '20',
                    reserved: '0',
                    available: '20',
                }),
            ],
            '/assets': () => catalog(),
        })
        const user = userEvent.setup()
        renderWallet()

        await screen.findByText('USDT')
        await user.click(screen.getByRole('button', { name: 'Пополнить BTC' }))
        const panel = await screen.findByRole('region', { name: 'Пополнение' })
        await within(panel).findByRole('combobox', { name: 'Актив' })
        await user.type(within(panel).getByLabelText('Сумма'), '3')

        act(() => {
            transferMock.restored = {
                key: 'restored-b',
                body: { asset_id: '2', direction: 'WITHDRAW', amount: '7.5' },
            }
            transferMock.state = { status: 'unknown', message: 'Результат неизвестен.' }
            transferMock.publish?.()
        })

        expect(screen.queryByRole('region', { name: 'Пополнение' })).toBeNull()
        expect(screen.queryByLabelText('Сумма')).toBeNull()
        const recovery = screen.getByRole('region', { name: 'Восстановление перевода' })
        expect(within(recovery).getByText('Вывод')).toBeDefined()
        expect(within(recovery).getByText('USDT')).toBeDefined()
        expect(within(recovery).getByText('7.5 USDT')).toBeDefined()
        expect(within(recovery).getByText('restored-b')).toBeDefined()

        act(() => {
            transferMock.restored = null
            transferMock.state = { status: 'success', message: 'Вывод выполнен' }
            transferMock.publish?.()
        })

        expect(await screen.findByText('Вывод выполнен')).toBeDefined()
        expect(screen.queryByRole('region', { name: 'Восстановление перевода' })).toBeNull()
        expect(screen.queryByRole('region', { name: 'Пополнение' })).toBeNull()
        expect(screen.queryByLabelText('Сумма')).toBeNull()
        expect(screen.queryByRole('group', { name: 'Подтверждение операции' })).toBeNull()
    })

    it('blocks operation retry on any storage error while recheck stays available', async () => {
        stubRequest({
            '/accounts': () => [makeAccount()],
            '/assets': () => catalog(),
        })
        transferMock.restored = {
            key: 'restored-b',
            body: { asset_id: '1', direction: 'DEPOSIT', amount: '10.5' },
        }
        transferMock.storageError = 'Обнаружена другая сохранённая попытка перевода.'
        transferMock.state = { status: 'unknown', message: 'Результат перевода неизвестен.' }
        const user = userEvent.setup()
        renderWallet()

        await screen.findByRole('table', { name: 'Балансы активов' })
        const recovery = screen.getByRole('region', { name: 'Восстановление перевода' })
        expect(within(recovery).getByText('restored-b')).toBeDefined()
        const retry = within(recovery).getByRole('button', {
            name: 'Повторить ту же операцию',
        })
        expect(retry.hasAttribute('disabled')).toBe(true)
        await user.click(retry)
        expect(transferMock.retryCalls).toBe(0)

        const recheck = screen.getByRole('button', { name: 'Проверить снова' })
        expect(recheck.hasAttribute('disabled')).toBe(false)
        await user.click(recheck)
        expect(transferMock.recheckCalls).toBe(1)

        for (const trigger of ['Пополнить', 'Вывести', 'Пополнить BTC', 'Вывести BTC']) {
            expect(screen.getByRole('button', { name: trigger }).hasAttribute('disabled')).toBe(
                true,
            )
        }
    })
})
