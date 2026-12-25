// @vitest-environment jsdom
import { QueryClientProvider, focusManager } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { WalletPage } from '@/pages/WalletPage'
import { ApiError } from '@/shared/api/error'
import type { TransferBody } from '@/features/transfers/types'
import type { Account } from './types'
import { catalog, makeAccount, makeClient, requestByEndpoint, stubMedia } from './testHelpers'

const mocks = vi.hoisted(() => ({ request: vi.fn() }))

vi.mock('@/features/auth/session/useAuth', () => ({
    useAuth: () => ({ request: mocks.request }),
}))

type TransferStatus = 'idle' | 'pending' | 'success' | 'error' | 'unknown'

const transferMock = vi.hoisted(() => ({
    calls: 0,
    submitted: [] as TransferBody[],
    submitCalls: 0,
    retryCalls: 0,
    clearCalls: 0,
    state: { status: 'idle' as TransferStatus, message: '' },
    set: null as null | ((status: TransferStatus, message?: string) => void),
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
            const [state, setState] = useState(transferMock.state)
            transferMock.set = (status, message = '') => {
                transferMock.state = { status, message }
                setState({ status, message })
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
            return { ...state, submit, retry, clear }
        },
    }
})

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
    transferMock.state = { status: 'idle', message: '' }
    transferMock.set = null
    transferMock.submitImpl = null
    transferMock.retryImpl = null
})

afterEach(() => {
    cleanup()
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
        mocks.request.mockReturnValueOnce(pending)
        renderWallet()

        expect(screen.getByRole('status').textContent).toContain('Загрузка балансов')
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
        mocks.request.mockReturnValueOnce(pending)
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
        mocks.request
            .mockRejectedValueOnce(new ApiError(503, 'DB_UNAVAILABLE', 'unavailable'))
            .mockReturnValueOnce(retry)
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
        mocks.request
            .mockResolvedValueOnce([makeAccount({ balance: '1', reserved: '0', available: '0.5' })])
            .mockReturnValueOnce(second)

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
        expect(mocks.request).toHaveBeenCalledTimes(2)
    })

    it('keeps the last balances and warns when a background refresh fails', async () => {
        vi.useFakeTimers()
        mocks.request
            .mockResolvedValueOnce([makeAccount({ balance: '10', reserved: '0', available: '9' })])
            .mockRejectedValueOnce(new ApiError(503, 'DB_UNAVAILABLE', 'unavailable'))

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
        requestByEndpoint(mocks.request, {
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
        requestByEndpoint(mocks.request, {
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
        requestByEndpoint(mocks.request, {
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
        requestByEndpoint(mocks.request, {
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
        requestByEndpoint(mocks.request, {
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
        requestByEndpoint(mocks.request, {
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
        requestByEndpoint(mocks.request, {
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
})
