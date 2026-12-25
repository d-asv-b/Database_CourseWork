// @vitest-environment jsdom
import { QueryClient, QueryClientProvider, focusManager } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { marketKeys } from '@/features/market/hooks/queries'
import { WalletPage } from '@/pages/WalletPage'
import { ApiError } from '@/shared/api/error'
import type { Account } from './types'

const mocks = vi.hoisted(() => ({ request: vi.fn() }))

vi.mock('@/features/auth/session/useAuth', () => ({
    useAuth: () => ({ request: mocks.request }),
}))

function makeAccount(overrides: Partial<Account> = {}): Account {
    return {
        id: '1',
        asset_id: '1',
        symbol: 'BTC',
        balance: '1',
        reserved: '0',
        available: '0.5',
        ...overrides,
    }
}

const assets = [
    { id: '1', symbol: 'BTC', name: 'Bitcoin', decimals: 8 },
    { id: '2', symbol: 'USDT', name: 'Tether', decimals: 6 },
    { id: '3', symbol: 'ETH', name: 'Ethereum', decimals: 18 },
]

function catalog() {
    return { items: assets, next_after: null }
}

function stubMedia(desktop = true) {
    vi.stubGlobal('matchMedia', (query: string) => ({
        matches: desktop && query === '(min-width: 48rem)',
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
    }))
}

function makeClient() {
    return new QueryClient({
        defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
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

function requestByEndpoint(
    handlers: Record<string, (options?: { query?: { after?: string } }) => unknown>,
) {
    mocks.request.mockImplementation(async (method, endpoint, options) => {
        const handler = handlers[endpoint]
        if (!handler) {
            throw new Error(`unexpected ${method} ${endpoint}`)
        }
        return handler(options)
    })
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

    it('renders exact large fractional and fully reserved balances for multiple assets', async () => {
        const large = '12345678901234567890.12345678901234567891'
        mocks.request.mockResolvedValueOnce([
            makeAccount({ balance: large, available: large }),
            makeAccount({
                id: '2',
                asset_id: '2',
                symbol: 'USDT',
                balance: '1000.50',
                reserved: '1000.50',
                available: '0',
            }),
            makeAccount({
                id: '3',
                asset_id: '3',
                symbol: 'ETH',
                balance: '0.00000000000000000001',
                reserved: '0.000000000000000000005',
                available: '0.000000000000000000005',
            }),
        ])
        renderWallet()

        const btc = (await screen.findByText('BTC')).closest('tr') as HTMLTableRowElement
        expect(within(btc).getAllByText(large)).toHaveLength(2)
        expect(within(btc).getByRole('button', { name: 'Пополнить BTC' })).toBeDefined()
        expect(within(btc).getByRole('button', { name: 'Вывести BTC' })).toBeDefined()

        const largeCells = within(btc).getAllByText(large)
        for (const cell of largeCells) {
            expect(cell.classList.contains('whitespace-nowrap')).toBe(true)
            expect(cell.classList.contains('wrap-anywhere')).toBe(false)
        }
        const actions = within(btc).getByRole('button', { name: 'Пополнить BTC' })
            .parentElement as HTMLElement
        expect(actions.classList.contains('flex-nowrap')).toBe(true)

        const usdt = screen.getByText('USDT').closest('tr') as HTMLTableRowElement
        expect(within(usdt).getAllByText('1000.5')).toHaveLength(2)
        expect(within(usdt).getByText('0')).toBeDefined()

        const eth = screen.getByText('ETH').closest('tr') as HTMLTableRowElement
        expect(within(eth).getByText('0.00000000000000000001')).toBeDefined()
        expect(within(eth).getAllByText('0.000000000000000000005')).toHaveLength(2)

        expect(screen.getByRole('columnheader', { name: 'В резерве' })).toBeDefined()
        expect(screen.getByRole('columnheader', { name: 'Доступно' })).toBeDefined()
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

    it('opens the deposit panel and lets a new user select an asset without an account', async () => {
        requestByEndpoint({
            '/accounts': () => [],
            '/assets': () => catalog(),
        })
        const user = userEvent.setup()
        renderWallet()

        await screen.findByText('В кошельке пока нет активов')
        await user.click(screen.getByRole('button', { name: 'Пополнить кошелёк' }))

        const panel = screen.getByRole('region', { name: 'Пополнение' })
        expect(document.activeElement).toBe(panel)
        expect(within(panel).getByText(/появится позже/)).toBeDefined()
        expect(within(panel).queryByRole('spinbutton')).toBeNull()
        const select = await within(panel).findByRole('combobox', { name: 'Актив' })
        expect(select.className).toContain('text-base')
        expect(select.className).toContain('sm:text-sm')
        expect(within(select).getByRole('option', { name: 'ETH — Ethereum' })).toBeDefined()

        await user.selectOptions(select, '3')
        expect((select as HTMLSelectElement).value).toBe('3')
        expect(mocks.request).toHaveBeenCalledWith('GET', '/assets', expect.anything())
    })

    it('loads all asset pages before showing deposit options', async () => {
        let assetCalls = 0
        mocks.request.mockImplementation(async (method, endpoint, options) => {
            if (endpoint === '/accounts') {
                return []
            }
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
        const user = userEvent.setup()
        renderWallet()

        await screen.findByText('В кошельке пока нет активов')
        await user.click(screen.getByRole('button', { name: 'Пополнить кошелёк' }))

        const panel = screen.getByRole('region', { name: 'Пополнение' })
        const select = await within(panel).findByRole('combobox', { name: 'Актив' })
        expect(within(select).getByRole('option', { name: 'ETH — Ethereum' })).toBeDefined()
        expect(assetCalls).toBe(2)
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
            if (endpoint === '/accounts') {
                return [makeAccount()]
            }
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
        renderWallet()

        await screen.findByText('BTC')
        await user.click(screen.getByRole('button', { name: 'Пополнить BTC' }))

        const panel = screen.getByRole('region', { name: 'Пополнение' })
        expect(within(panel).getByText('Загрузка активов…')).toBeDefined()

        await act(async () => {
            failAssets(new ApiError(503, 'DB_UNAVAILABLE', 'unavailable'))
        })

        expect(await within(panel).findByText('Не удалось загрузить активы')).toBeDefined()
        const retry = within(panel).getByRole('button', { name: 'Повторить' })
        await user.click(retry)
        await waitFor(() => {
            expect(retry.hasAttribute('disabled')).toBe(true)
        })
        expect(retry.textContent).toBe('Загрузка…')

        await act(async () => {
            finishRetry({ items: assets.slice(1), next_after: null })
        })
        const select = (await within(panel).findByRole('combobox', {
            name: 'Актив',
        })) as HTMLSelectElement
        expect(select.value).toBe('')
        expect(within(select).queryByRole('option', { name: /BTC/ })).toBeNull()
    })

    it('warns when the asset list refresh fails and keeps the current selection', async () => {
        let assetCalls = 0
        mocks.request.mockImplementation(async (method, endpoint) => {
            if (endpoint === '/accounts') {
                return [makeAccount()]
            }
            if (endpoint === '/assets') {
                assetCalls += 1
                if (assetCalls === 1) {
                    return catalog()
                }
                throw new ApiError(503, 'DB_UNAVAILABLE', 'unavailable')
            }
            throw new Error(`unexpected ${method} ${endpoint}`)
        })
        const user = userEvent.setup()
        renderWallet()

        await screen.findByText('BTC')
        await user.click(screen.getByRole('button', { name: 'Пополнить BTC' }))
        const panel = screen.getByRole('region', { name: 'Пополнение' })
        const select = (await within(panel).findByRole('combobox', {
            name: 'Актив',
        })) as HTMLSelectElement
        expect(select.value).toBe('1')

        await act(async () => {
            focusManager.setFocused(false)
            focusManager.setFocused(true)
        })

        expect(
            await within(panel).findByText(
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
        let assetCalls = 0
        mocks.request.mockImplementation(async (method, endpoint) => {
            if (endpoint === '/accounts') {
                return [makeAccount()]
            }
            if (endpoint === '/assets') {
                assetCalls += 1
                return pendingAssets
            }
            throw new Error(`unexpected ${method} ${endpoint}`)
        })
        const client = makeClient()
        client.setQueryData(marketKeys.assets(), assets.slice(1, 2))
        const user = userEvent.setup()
        renderWallet(client)

        await screen.findByText('BTC')
        await user.click(screen.getByRole('button', { name: 'Пополнить BTC' }))
        const panel = screen.getByRole('region', { name: 'Пополнение' })
        const select = within(panel).getByRole('combobox', { name: 'Актив' }) as HTMLSelectElement
        await waitFor(() => {
            expect(assetCalls).toBe(1)
        })
        expect(within(select).queryByRole('option', { name: /BTC/ })).toBeNull()

        await act(async () => {
            finishAssets(catalog())
        })

        await waitFor(() => {
            expect(within(select).getByRole('option', { name: 'BTC — Bitcoin' })).toBeDefined()
        })
        expect(select.value).toBe('1')
    })

    it('keeps the deposit selection on refresh error and clears it after a refresh without the asset', async () => {
        let assetCalls = 0
        mocks.request.mockImplementation(async (method, endpoint) => {
            if (endpoint === '/accounts') {
                return [makeAccount()]
            }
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
        const user = userEvent.setup()
        renderWallet(client)

        await screen.findByText('BTC')
        await user.click(screen.getByRole('button', { name: 'Пополнить BTC' }))
        const panel = screen.getByRole('region', { name: 'Пополнение' })
        const select = within(panel).getByRole('combobox', { name: 'Актив' }) as HTMLSelectElement
        expect(
            await within(panel).findByText(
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
            if (endpoint === '/accounts') {
                return [makeAccount()]
            }
            if (endpoint === '/assets') {
                const index = Math.min(assetCalls, lists.length - 1)
                assetCalls += 1
                return lists[index]
            }
            throw new Error(`unexpected ${method} ${endpoint}`)
        })
        const user = userEvent.setup()
        renderWallet()

        await screen.findByText('BTC')
        await user.click(screen.getByRole('button', { name: 'Пополнить BTC' }))
        const panel = screen.getByRole('region', { name: 'Пополнение' })
        const select = (await within(panel).findByRole('combobox', {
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

    it('reselects the row asset when the same row action is clicked again', async () => {
        requestByEndpoint({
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

    it('moves focus to the panel on open and returns it to the trigger on close', async () => {
        requestByEndpoint({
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
        requestByEndpoint({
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
        }

        await user.click(screen.getByRole('button', { name: 'Закрыть' }))
        expectExpanded(null, null)
    })

    it('limits withdrawal to own accounts and preselects the asset from a row', async () => {
        mocks.request
            .mockResolvedValueOnce([
                makeAccount(),
                makeAccount({
                    id: '2',
                    asset_id: '2',
                    symbol: 'USDT',
                    balance: '20',
                    reserved: '5',
                    available: '15',
                }),
            ])
            .mockResolvedValueOnce(catalog())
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
        expect(within(panel).getByText(/появится позже/)).toBeDefined()
        expect(within(panel).queryByRole('spinbutton')).toBeNull()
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

    it('renders account cards on narrow screens', async () => {
        stubMedia(false)
        const large = '12345678901234567890.12345678901234567891'
        mocks.request.mockResolvedValueOnce([
            makeAccount({ balance: large, reserved: '1', available: '9' }),
        ])
        renderWallet()

        const list = await screen.findByRole('list', { name: 'Балансы активов' })
        expect(screen.queryByRole('table')).toBeNull()
        expect(screen.getByText(large)).toBeDefined()
        expect(screen.getByText('1')).toBeDefined()
        expect(screen.getByText('9')).toBeDefined()
        expect(screen.getByText(large).classList.contains('wrap-anywhere')).toBe(true)
        expect(within(list).getByRole('button', { name: 'Пополнить BTC' })).toBeDefined()
        expect(within(list).getByRole('button', { name: 'Вывести BTC' })).toBeDefined()
    })
})
