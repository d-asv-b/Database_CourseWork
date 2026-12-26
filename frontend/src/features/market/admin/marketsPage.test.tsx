// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { marketErrorMessage } from './errors'
import { marketKeys } from '@/features/market/hooks/queries'
import { MarketsPage } from '@/pages/admin/MarketsPage'
import { ApiError } from '@/shared/api/error'
import type { Asset, Market } from './types'

const mocks = vi.hoisted(() => ({ request: vi.fn() }))

vi.mock('@/features/auth/session/useAuth', () => ({
    useAuth: () => ({ request: mocks.request, user: { id: '1' } }),
}))

const catalogAssets: Asset[] = [
    { id: '1', symbol: 'BTC', name: 'Bitcoin', decimals: 8 },
    { id: '2', symbol: 'USDT', name: 'Tether', decimals: 6 },
    { id: '3', symbol: 'ETH', name: 'Ethereum', decimals: 18 },
    { id: '4', symbol: 'SOL', name: 'Solana', decimals: 9 },
]

const activeBtc: Market = {
    id: '10',
    base_asset_id: '1',
    quote_asset_id: '2',
    tick_size: '0.01',
    quantity_step: '0.001',
    min_quantity: '0.001',
    status: 'ACTIVE',
}

const inactiveEth: Market = {
    id: '20',
    base_asset_id: '3',
    quote_asset_id: '2',
    tick_size: '0.05',
    quantity_step: '0.02',
    min_quantity: '0.1',
    status: 'INACTIVE',
}

interface RequestOptions {
    path?: { id?: string }
    body?: unknown
    query?: { after?: string }
    signal?: AbortSignal
}

type Handler = (options?: RequestOptions) => unknown

function stubRequest(handlers: Record<string, Handler>) {
    mocks.request.mockImplementation(async (method, endpoint, options) => {
        const handler = handlers[`${method} ${endpoint}`] ?? handlers[endpoint]
        if (!handler) {
            throw new Error(`unexpected ${method} ${endpoint}`)
        }

        return handler(options as RequestOptions | undefined)
    })
}

function catalog<T>(items: T[]) {
    return { items, next_after: null }
}

function deferred<T>() {
    let resolve!: (value: T) => void
    let reject!: (error: unknown) => void
    const promise = new Promise<T>((onResolve, onReject) => {
        resolve = onResolve
        reject = onReject
    })

    return { promise, resolve, reject }
}

function makeClient() {
    return new QueryClient({
        defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    })
}

function stubMedia(desktop = true) {
    vi.stubGlobal('matchMedia', (query: string) => ({
        matches: desktop && query === '(min-width: 48rem)',
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
    }))
}

function renderMarkets(client = makeClient()) {
    return {
        client,
        ...render(
            <QueryClientProvider client={client}>
                <MarketsPage />
            </QueryClientProvider>,
        ),
    }
}

function resetMarkets(initial: Market[] = [activeBtc, inactiveEth]) {
    let items = initial.map((market) => ({ ...market }))

    return {
        get: () => catalog(items),
        set: (next: Market[]) => {
            items = next.map((market) => ({ ...market }))
        },
    }
}

beforeEach(() => {
    mocks.request.mockReset()
    stubMedia(true)
    document.title = ''
})

afterEach(() => {
    cleanup()
    vi.unstubAllGlobals()
})

describe('MarketsPage', () => {
    it('shows a loading state and then the market table with title and create button', async () => {
        stubRequest({
            'GET /assets': () => catalog(catalogAssets),
            'GET /markets': () => catalog([activeBtc, inactiveEth]),
        })
        renderMarkets()

        expect(screen.getByRole('heading', { name: 'Рынки', level: 2 })).toBeDefined()
        expect(screen.getByText('Загрузка рынков…')).toBeDefined()

        const table = await screen.findByRole('table', { name: 'Справочник рынков' })

        expect(within(table).getByText('BTC/USDT')).toBeDefined()
        expect(within(table).getByText('ETH/USDT')).toBeDefined()
        expect(within(table).getByText('0.01')).toBeDefined()
        expect(within(table).getByText('Активен')).toBeDefined()
        expect(within(table).getByText('Неактивен')).toBeDefined()
        expect(within(table).getByRole('button', { name: 'Деактивировать BTC/USDT' })).toBeDefined()
        expect(within(table).getByRole('button', { name: 'Активировать ETH/USDT' })).toBeDefined()
        expect(within(table).getByRole('button', { name: 'Изменить ETH/USDT' })).toBeDefined()
        expect(screen.getByRole('button', { name: 'Создать рынок' })).toBeDefined()
        expect(document.title).toBe('')
    })

    it('does not claim the catalog is empty while loading and shows the empty state afterwards', async () => {
        const pending = deferred<unknown>()
        stubRequest({
            'GET /assets': () => catalog(catalogAssets),
            'GET /markets': () => pending.promise,
        })
        renderMarkets()

        expect(screen.getByText('Загрузка рынков…')).toBeDefined()
        expect(screen.queryByText('В справочнике пока нет рынков')).toBeNull()

        await act(async () => {
            pending.resolve(catalog([]))
        })

        expect(await screen.findByText('В справочнике пока нет рынков')).toBeDefined()
        expect(screen.queryByText('Загрузка рынков…')).toBeNull()
        expect(screen.queryByRole('table')).toBeNull()
        expect(screen.getByRole('button', { name: 'Создать рынок' }).hasAttribute('disabled')).toBe(
            false,
        )
    })

    it('shows a load error, blocks duplicate retries while retrying, and loads after retry', async () => {
        let marketCalls = 0
        let finishRetry!: (value: unknown) => void
        const retryPending = new Promise((resolve) => {
            finishRetry = resolve
        })
        stubRequest({
            'GET /assets': () => catalog(catalogAssets),
            'GET /markets': () => {
                marketCalls += 1
                if (marketCalls === 1) {
                    return Promise.reject(new ApiError(503, 'DB_UNAVAILABLE', 'unavailable'))
                }

                return retryPending
            },
        })
        const user = userEvent.setup()
        renderMarkets()

        expect(await screen.findByText('Не удалось загрузить рынки')).toBeDefined()
        expect(screen.queryByText('В справочнике пока нет рынков')).toBeNull()
        const retry = screen.getByRole('button', { name: 'Повторить' })

        await user.click(retry)

        const busy = screen.getByRole('button', { name: 'Загрузка…' })
        expect(busy.hasAttribute('disabled')).toBe(true)
        fireEvent.click(busy)
        expect(marketCalls).toBe(2)

        await act(async () => {
            finishRetry(catalog([activeBtc, inactiveEth]))
        })

        expect(await screen.findByRole('table', { name: 'Справочник рынков' })).toBeDefined()
        expect(screen.queryByText('Не удалось загрузить рынки')).toBeNull()
    })

    it('keeps stale rows visible when a refresh fails and retries without hiding them', async () => {
        const staleText = 'Не удалось обновить рынки. Показаны последние известные данные.'
        const markets = resetMarkets()
        let marketCalls = 0
        let finishRetry!: (value: unknown) => void
        const retryPending = new Promise((resolve) => {
            finishRetry = resolve
        })
        stubRequest({
            'GET /assets': () => catalog(catalogAssets),
            'GET /markets': () => {
                marketCalls += 1
                if (marketCalls === 1) {
                    return markets.get()
                }
                if (marketCalls === 2) {
                    return Promise.reject(new ApiError(503, 'DB_UNAVAILABLE', 'unavailable'))
                }

                return retryPending
            },
        })
        const { client } = renderMarkets()
        const user = userEvent.setup()

        expect(await screen.findByText('BTC/USDT')).toBeDefined()

        await act(async () => {
            await client.invalidateQueries({ queryKey: marketKeys.markets() })
        })

        expect(await screen.findByText(staleText)).toBeDefined()
        expect(screen.getByText('BTC/USDT')).toBeDefined()
        expect(screen.getByRole('button', { name: 'Изменить ETH/USDT' })).toBeDefined()

        await user.click(screen.getByRole('button', { name: 'Повторить' }))

        expect(marketCalls).toBe(3)
        const busy = screen.getByRole('button', { name: 'Загрузка…' })
        expect(busy.hasAttribute('disabled')).toBe(true)
        expect(screen.getByText(staleText)).toBeDefined()
        expect(screen.getByText('BTC/USDT')).toBeDefined()

        fireEvent.click(busy)
        expect(marketCalls).toBe(3)

        await act(async () => {
            finishRetry(catalog([{ ...activeBtc, tick_size: '0.011' }, inactiveEth]))
        })

        expect(await screen.findByText('0.011')).toBeDefined()
        await waitFor(() => {
            expect(screen.queryByText(staleText)).toBeNull()
        })
    })

    it('activates a market directly without a dialog, locks repeats, and confirms success', async () => {
        const markets = resetMarkets()
        const put = deferred<Market>()
        let putCalls = 0
        let lastOptions: RequestOptions | undefined
        stubRequest({
            'GET /assets': () => catalog(catalogAssets),
            'GET /markets': () => markets.get(),
            'PUT /markets/{id}/status': (options) => {
                putCalls += 1
                lastOptions = options
                return put.promise
            },
        })
        const user = userEvent.setup()
        renderMarkets()

        expect(await screen.findByText('ETH/USDT')).toBeDefined()
        await user.click(screen.getByRole('button', { name: 'Активировать ETH/USDT' }))

        expect(screen.queryByRole('alertdialog')).toBeNull()
        expect(putCalls).toBe(1)
        expect(lastOptions?.path).toEqual({ id: '20' })
        expect(lastOptions?.body).toEqual({ status: 'ACTIVE' })
        expect(screen.getByRole('button', { name: 'Создать рынок' }).hasAttribute('disabled')).toBe(
            true,
        )
        expect(
            screen
                .getByRole('button', { name: 'Деактивировать BTC/USDT' })
                .hasAttribute('disabled'),
        ).toBe(true)
        expect(screen.queryByText(/активирован/)).toBeNull()

        fireEvent.click(screen.getByRole('button', { name: 'Активировать ETH/USDT' }))
        fireEvent.click(screen.getByRole('button', { name: 'Создать рынок' }))
        expect(putCalls).toBe(1)
        expect(screen.queryByLabelText('Базовый актив')).toBeNull()

        const activated: Market = { ...inactiveEth, status: 'ACTIVE' }
        markets.set([activeBtc, activated])
        await act(async () => {
            put.resolve(activated)
        })

        expect(await screen.findByText('Рынок ETH/USDT активирован')).toBeDefined()
        await waitFor(() => {
            expect(screen.getAllByText('Активен')).toHaveLength(2)
        })
        expect(putCalls).toBe(1)
    })

    it('shows an activation error during refresh and never retries the request automatically', async () => {
        const markets = resetMarkets()
        const failure = new ApiError(503, 'DB_UNAVAILABLE', 'unavailable')
        let putCalls = 0
        let marketCalls = 0
        let finishRefresh!: (value: unknown) => void
        const refreshPending = new Promise((resolve) => {
            finishRefresh = resolve
        })
        stubRequest({
            'GET /assets': () => catalog(catalogAssets),
            'GET /markets': () => {
                marketCalls += 1
                if (marketCalls === 3) {
                    return refreshPending
                }

                return markets.get()
            },
            'PUT /markets/{id}/status': () => {
                putCalls += 1
                if (putCalls === 1) {
                    return Promise.reject(failure)
                }

                return Promise.resolve({ ...inactiveEth, status: 'ACTIVE' })
            },
        })
        const { client } = renderMarkets()
        const user = userEvent.setup()

        expect(await screen.findByText('ETH/USDT')).toBeDefined()
        await user.click(screen.getByRole('button', { name: 'Активировать ETH/USDT' }))

        const alert = await screen.findByRole('alert')
        expect(alert.textContent).toBe(marketErrorMessage(failure))
        expect(putCalls).toBe(1)
        expect(screen.queryByText(/активирован/)).toBeNull()

        act(() => {
            void client.invalidateQueries({ queryKey: marketKeys.markets() })
        })
        await waitFor(() => expect(marketCalls).toBe(3))

        expect(screen.getByRole('alert').textContent).toBe(marketErrorMessage(failure))
        expect(putCalls).toBe(1)
        expect(screen.queryByText(/активирован/)).toBeNull()

        await act(async () => {
            finishRefresh(markets.get())
            await refreshPending
        })

        expect(screen.getByRole('alert').textContent).toBe(marketErrorMessage(failure))
        expect(putCalls).toBe(1)

        markets.set([activeBtc, { ...inactiveEth, status: 'ACTIVE' }])
        await user.click(screen.getByRole('button', { name: 'Активировать ETH/USDT' }))

        expect(await screen.findByText('Рынок ETH/USDT активирован')).toBeDefined()
        expect(putCalls).toBe(2)
        expect(screen.queryByRole('alert')).toBeNull()
    })

    it('requires confirmation for deactivation, cancels without a request, and returns focus', async () => {
        const markets = resetMarkets()
        const deactivated: Market = { ...activeBtc, status: 'INACTIVE' }
        let putCalls = 0
        stubRequest({
            'GET /assets': () => catalog(catalogAssets),
            'GET /markets': () => markets.get(),
            'PUT /markets/{id}/status': () => {
                putCalls += 1
                markets.set([deactivated, inactiveEth])
                return Promise.resolve(deactivated)
            },
        })
        const user = userEvent.setup()
        renderMarkets()

        expect(await screen.findByText('BTC/USDT')).toBeDefined()
        const trigger = screen.getByRole('button', { name: 'Деактивировать BTC/USDT' })
        await user.click(trigger)

        let dialog = screen.getByRole('alertdialog', { name: /BTC\/USDT/ })
        expect(within(dialog).getByText(/Все открытые заявки/)).toBeDefined()
        expect(putCalls).toBe(0)

        await user.click(within(dialog).getByRole('button', { name: 'Отмена' }))

        expect(screen.queryByRole('alertdialog')).toBeNull()
        expect(putCalls).toBe(0)
        expect(screen.queryByText(/деактивирован/)).toBeNull()
        await waitFor(() => {
            expect(document.activeElement).toBe(trigger)
        })

        await user.click(trigger)
        dialog = screen.getByRole('alertdialog', { name: /BTC\/USDT/ })
        await user.click(within(dialog).getByRole('button', { name: 'Деактивировать рынок' }))

        expect(putCalls).toBe(1)
    })

    it('shows the confirmed status during an unfinished refetch and accepts a later GET status', async () => {
        const markets = resetMarkets()
        const activated: Market = { ...inactiveEth, status: 'ACTIVE' }
        const put = deferred<Market>()
        let marketCalls = 0
        let finishRefresh!: (value: unknown) => void
        const refreshPending = new Promise((resolve) => {
            finishRefresh = resolve
        })
        stubRequest({
            'GET /assets': () => catalog(catalogAssets),
            'GET /markets': () => {
                marketCalls += 1
                if (marketCalls === 2) {
                    return refreshPending
                }

                return markets.get()
            },
            'PUT /markets/{id}/status': () => put.promise,
        })
        const user = userEvent.setup()
        renderMarkets()

        expect(await screen.findByText('ETH/USDT')).toBeDefined()
        await user.click(screen.getByRole('button', { name: 'Активировать ETH/USDT' }))

        markets.set([activeBtc, activated])
        await act(async () => {
            put.resolve(activated)
            await put.promise
        })

        await waitFor(() => expect(marketCalls).toBe(2))
        expect(screen.getByRole('button', { name: 'Деактивировать ETH/USDT' })).toBeDefined()
        expect(screen.getAllByText('Активен')).toHaveLength(2)

        markets.set([activeBtc, inactiveEth])
        await act(async () => {
            finishRefresh(markets.get())
            await refreshPending
        })

        expect(await screen.findByRole('button', { name: 'Активировать ETH/USDT' })).toBeDefined()
        expect(screen.getAllByText('Неактивен')).toHaveLength(1)
    })

    it('locks the deactivation dialog while pending and confirms success only after the response', async () => {
        const markets = resetMarkets()
        const put = deferred<Market>()
        let putCalls = 0
        let lastOptions: RequestOptions | undefined
        stubRequest({
            'GET /assets': () => catalog(catalogAssets),
            'GET /markets': () => markets.get(),
            'PUT /markets/{id}/status': (options) => {
                putCalls += 1
                lastOptions = options
                return put.promise
            },
        })
        const user = userEvent.setup()
        renderMarkets()

        expect(await screen.findByText('BTC/USDT')).toBeDefined()
        await user.click(screen.getByRole('button', { name: 'Деактивировать BTC/USDT' }))
        const dialog = screen.getByRole('alertdialog', { name: /BTC\/USDT/ })
        await user.click(within(dialog).getByRole('button', { name: 'Деактивировать рынок' }))

        expect(putCalls).toBe(1)
        expect(lastOptions?.path).toEqual({ id: '10' })
        expect(lastOptions?.body).toEqual({ status: 'INACTIVE' })
        expect(screen.getByText('Деактивация…')).toBeDefined()
        const cancel = screen.getByRole('button', { name: 'Отмена' })
        const confirm = screen.getByRole('button', { name: 'Деактивировать рынок' })
        expect(cancel.hasAttribute('disabled')).toBe(true)
        expect(confirm.hasAttribute('disabled')).toBe(true)
        expect(
            screen
                .getByRole('button', { name: 'Создать рынок', hidden: true })
                .hasAttribute('disabled'),
        ).toBe(true)
        expect(screen.queryByText(/деактивирован/)).toBeNull()

        fireEvent.click(cancel)
        fireEvent.click(confirm)
        expect(putCalls).toBe(1)
        expect(screen.getByRole('alertdialog', { name: /BTC\/USDT/ })).toBeDefined()

        const deactivated: Market = { ...activeBtc, status: 'INACTIVE' }
        markets.set([deactivated, inactiveEth])
        await act(async () => {
            put.resolve(deactivated)
        })

        expect(await screen.findByText('Рынок BTC/USDT деактивирован')).toBeDefined()
        expect(screen.queryByRole('alertdialog')).toBeNull()
        await waitFor(() => {
            expect(screen.getAllByText('Неактивен')).toHaveLength(2)
        })
    })

    it('keeps the dialog open with an error, does not auto-retry, and allows a manual retry', async () => {
        const markets = resetMarkets()
        const failure = new ApiError(409, 'MARKET_HAS_OPEN_ORDERS', 'open orders')
        const secondPut = deferred<Market>()
        let putCalls = 0
        let marketCalls = 0
        let finishRefresh!: (value: unknown) => void
        const refreshPending = new Promise((resolve) => {
            finishRefresh = resolve
        })
        stubRequest({
            'GET /assets': () => catalog(catalogAssets),
            'GET /markets': () => {
                marketCalls += 1
                if (marketCalls === 3) {
                    return refreshPending
                }

                return markets.get()
            },
            'PUT /markets/{id}/status': () => {
                putCalls += 1
                if (putCalls === 1) {
                    return Promise.reject(failure)
                }

                return secondPut.promise
            },
        })
        const { client } = renderMarkets()
        const user = userEvent.setup()

        expect(await screen.findByText('BTC/USDT')).toBeDefined()
        await user.click(screen.getByRole('button', { name: 'Деактивировать BTC/USDT' }))
        const dialog = screen.getByRole('alertdialog', { name: /BTC\/USDT/ })
        await user.click(within(dialog).getByRole('button', { name: 'Деактивировать рынок' }))

        const alert = await within(dialog).findByRole('alert')
        expect(alert.textContent).toBe(marketErrorMessage(failure))
        expect(putCalls).toBe(1)
        expect(screen.getByRole('alertdialog', { name: /BTC\/USDT/ })).toBeDefined()
        expect(screen.queryByText(/деактивирован/)).toBeNull()
        expect(
            within(dialog)
                .getByRole('button', { name: 'Деактивировать рынок' })
                .hasAttribute('disabled'),
        ).toBe(false)

        act(() => {
            void client.invalidateQueries({ queryKey: marketKeys.markets() })
        })
        await waitFor(() => expect(marketCalls).toBe(3))

        expect(within(dialog).getByRole('alert').textContent).toBe(marketErrorMessage(failure))
        expect(putCalls).toBe(1)

        await act(async () => {
            finishRefresh(markets.get())
            await refreshPending
        })

        expect(putCalls).toBe(1)
        expect(within(dialog).getByRole('alert').textContent).toBe(marketErrorMessage(failure))

        const deactivated: Market = { ...activeBtc, status: 'INACTIVE' }
        markets.set([deactivated, inactiveEth])
        await user.click(within(dialog).getByRole('button', { name: 'Деактивировать рынок' }))

        expect(putCalls).toBe(2)
        await act(async () => {
            secondPut.resolve(deactivated)
        })

        expect(await screen.findByText('Рынок BTC/USDT деактивирован')).toBeDefined()
        expect(screen.queryByRole('alertdialog')).toBeNull()
    })

    it('resets a stale deactivation dialog when the market status changes', async () => {
        const markets = resetMarkets()
        let putCalls = 0
        stubRequest({
            'GET /assets': () => catalog(catalogAssets),
            'GET /markets': () => markets.get(),
            'PUT /markets/{id}/status': () => {
                putCalls += 1
                return Promise.resolve({ ...activeBtc, status: 'INACTIVE' })
            },
        })
        const { client } = renderMarkets()
        const user = userEvent.setup()

        expect(await screen.findByText('BTC/USDT')).toBeDefined()
        await user.click(screen.getByRole('button', { name: 'Деактивировать BTC/USDT' }))
        expect(screen.getByRole('alertdialog', { name: /BTC\/USDT/ })).toBeDefined()

        markets.set([{ ...activeBtc, status: 'INACTIVE' }, inactiveEth])
        await act(async () => {
            await client.invalidateQueries({ queryKey: marketKeys.markets() })
        })

        await waitFor(() => {
            expect(screen.queryByRole('alertdialog')).toBeNull()
        })
        expect(putCalls).toBe(0)
        expect(screen.queryByText(/деактивирован/)).toBeNull()
    })

    it('creates a market in an inline form, locks controls, and confirms success', async () => {
        const markets = resetMarkets()
        const created: Market = {
            id: '30',
            base_asset_id: '4',
            quote_asset_id: '2',
            tick_size: '1.5',
            quantity_step: '0.1',
            min_quantity: '0.2',
            status: 'INACTIVE',
        }
        const post = deferred<Market>()
        let postCalls = 0
        let postBody: unknown
        stubRequest({
            'GET /assets': () => catalog(catalogAssets),
            'GET /markets': () => markets.get(),
            'POST /markets': (options) => {
                postCalls += 1
                postBody = options?.body
                return post.promise
            },
        })
        const user = userEvent.setup()
        renderMarkets()

        expect(await screen.findByText('BTC/USDT')).toBeDefined()
        const trigger = screen.getByRole('button', { name: 'Создать рынок' })
        await user.click(trigger)

        const base = screen.getByLabelText('Базовый актив') as HTMLSelectElement
        expect(document.activeElement).toBe(base)
        expect(screen.getByRole('form', { name: 'Новый рынок' })).toBeDefined()

        await user.selectOptions(base, '4')
        await user.selectOptions(screen.getByLabelText('Котируемый актив'), '2')
        await user.type(screen.getByLabelText('Шаг цены'), '1.5')
        await user.type(screen.getByLabelText('Шаг количества'), '0.1')
        await user.type(screen.getByLabelText('Минимальное количество'), '0.2')
        await user.click(screen.getByRole('button', { name: 'Сохранить' }))

        await waitFor(() => {
            expect(postBody).toEqual({
                base_asset_id: '4',
                quote_asset_id: '2',
                tick_size: '1.5',
                quantity_step: '0.1',
                min_quantity: '0.2',
            })
        })
        expect(postCalls).toBe(1)
        expect(screen.getByText('Сохранение…')).toBeDefined()
        expect(screen.getByRole('button', { name: 'Сохранить' }).hasAttribute('disabled')).toBe(
            true,
        )
        expect(screen.getByRole('button', { name: 'Отмена' }).hasAttribute('disabled')).toBe(true)
        expect(trigger.hasAttribute('disabled')).toBe(true)
        expect(screen.getByLabelText('Шаг цены').hasAttribute('disabled')).toBe(true)
        expect(
            screen.getByRole('button', { name: 'Изменить ETH/USDT' }).hasAttribute('disabled'),
        ).toBe(true)
        expect(screen.queryByText(/создан/)).toBeNull()

        fireEvent.click(screen.getByRole('button', { name: 'Отмена' }))
        fireEvent.click(screen.getByRole('button', { name: 'Изменить ETH/USDT' }))
        expect(screen.getByRole('form', { name: 'Новый рынок' })).toBeDefined()
        expect(screen.queryByText(/создан/)).toBeNull()

        markets.set([activeBtc, inactiveEth, created])
        await act(async () => {
            post.resolve(created)
        })

        expect(await screen.findByText('Рынок SOL/USDT создан')).toBeDefined()
        expect(screen.queryByLabelText('Шаг цены')).toBeNull()
        expect(await screen.findByText('SOL/USDT')).toBeDefined()
        await waitFor(() => {
            expect(document.activeElement).toBe(trigger)
        })
    })

    it('edits parameters of an inactive market, locks repeats, and confirms success', async () => {
        const markets = resetMarkets()
        const updated: Market = {
            ...inactiveEth,
            tick_size: '0.06',
            quantity_step: '0.02',
            min_quantity: '0.1',
        }
        const put = deferred<Market>()
        let putCalls = 0
        let lastOptions: RequestOptions | undefined
        stubRequest({
            'GET /assets': () => catalog(catalogAssets),
            'GET /markets': () => markets.get(),
            'PUT /markets/{id}/parameters': (options) => {
                putCalls += 1
                lastOptions = options
                return put.promise
            },
        })
        const user = userEvent.setup()
        renderMarkets()

        expect(await screen.findByText('ETH/USDT')).toBeDefined()
        const trigger = screen.getByRole('button', { name: 'Изменить ETH/USDT' })
        await user.click(trigger)

        expect(screen.getByRole('form', { name: 'Изменение рынка ETH/USDT' })).toBeDefined()
        const base = screen.getByLabelText('Базовый актив') as HTMLSelectElement
        const quote = screen.getByLabelText('Котируемый актив') as HTMLSelectElement
        expect(base.disabled).toBe(true)
        expect(quote.disabled).toBe(true)
        expect(base.value).toBe('3')
        expect(quote.value).toBe('2')
        const tick = screen.getByLabelText('Шаг цены') as HTMLInputElement
        expect(tick.value).toBe('0.05')
        expect(document.activeElement).toBe(tick)

        await user.clear(tick)
        await user.type(tick, '0.06')
        await user.click(screen.getByRole('button', { name: 'Сохранить' }))

        await waitFor(() => {
            expect(putCalls).toBe(1)
        })
        expect(lastOptions?.path).toEqual({ id: '20' })
        expect(lastOptions?.body).toEqual({
            tick_size: '0.06',
            quantity_step: '0.02',
            min_quantity: '0.1',
        })
        expect(screen.getByRole('button', { name: 'Сохранить' }).hasAttribute('disabled')).toBe(
            true,
        )
        expect(screen.getByRole('button', { name: 'Отмена' }).hasAttribute('disabled')).toBe(true)
        expect(trigger.hasAttribute('disabled')).toBe(true)
        expect(screen.queryByText(/сохранён/)).toBeNull()

        fireEvent.click(screen.getByRole('button', { name: 'Отмена' }))
        expect(screen.getByRole('form', { name: 'Изменение рынка ETH/USDT' })).toBeDefined()

        markets.set([activeBtc, updated])
        await act(async () => {
            put.resolve(updated)
        })

        expect(await screen.findByText('Рынок ETH/USDT сохранён')).toBeDefined()
        expect(screen.queryByLabelText('Шаг цены')).toBeNull()
        expect(await screen.findByText('0.06')).toBeDefined()
        await waitFor(() => {
            expect(document.activeElement).toBe(trigger)
        })
    })

    it('does not reopen a stale edit form when the status flips back and does not cover another dialog', async () => {
        const markets = resetMarkets()
        stubRequest({
            'GET /assets': () => catalog(catalogAssets),
            'GET /markets': () => markets.get(),
        })
        const { client } = renderMarkets()
        const user = userEvent.setup()

        expect(await screen.findByText('ETH/USDT')).toBeDefined()
        await user.click(screen.getByRole('button', { name: 'Изменить ETH/USDT' }))
        expect(screen.getByRole('form', { name: 'Изменение рынка ETH/USDT' })).toBeDefined()

        markets.set([activeBtc, { ...inactiveEth, status: 'ACTIVE' }])
        await act(async () => {
            await client.invalidateQueries({ queryKey: marketKeys.markets() })
        })
        await waitFor(() => {
            expect(screen.queryByRole('form')).toBeNull()
        })

        await user.click(screen.getByRole('button', { name: 'Деактивировать BTC/USDT' }))
        expect(screen.getByRole('alertdialog', { name: /BTC\/USDT/ })).toBeDefined()

        markets.set([activeBtc, inactiveEth])
        await act(async () => {
            await client.invalidateQueries({ queryKey: marketKeys.markets() })
        })

        await waitFor(() => {
            expect(screen.getAllByText('Неактивен')).toHaveLength(1)
        })
        expect(screen.queryByRole('form')).toBeNull()
        expect(screen.getByRole('alertdialog', { name: /BTC\/USDT/ })).toBeDefined()
    })

    it('does not reopen a stale deactivation dialog when the status flips back and does not replace another form', async () => {
        const markets = resetMarkets()
        stubRequest({
            'GET /assets': () => catalog(catalogAssets),
            'GET /markets': () => markets.get(),
        })
        const { client } = renderMarkets()
        const user = userEvent.setup()

        expect(await screen.findByText('BTC/USDT')).toBeDefined()
        await user.click(screen.getByRole('button', { name: 'Деактивировать BTC/USDT' }))
        expect(screen.getByRole('alertdialog', { name: /BTC\/USDT/ })).toBeDefined()

        markets.set([{ ...activeBtc, status: 'INACTIVE' }, inactiveEth])
        await act(async () => {
            await client.invalidateQueries({ queryKey: marketKeys.markets() })
        })
        await waitFor(() => {
            expect(screen.queryByRole('alertdialog')).toBeNull()
        })

        await user.click(screen.getByRole('button', { name: 'Изменить ETH/USDT' }))
        expect(screen.getByRole('form', { name: 'Изменение рынка ETH/USDT' })).toBeDefined()

        markets.set([activeBtc, inactiveEth])
        await act(async () => {
            await client.invalidateQueries({ queryKey: marketKeys.markets() })
        })

        await waitFor(() => {
            expect(screen.getByRole('button', { name: 'Деактивировать BTC/USDT' })).toBeDefined()
        })
        expect(screen.queryByRole('alertdialog')).toBeNull()
        expect(screen.getByRole('form', { name: 'Изменение рынка ETH/USDT' })).toBeDefined()
    })

    it('closes an edit form when the market stops being inactive', async () => {
        const markets = resetMarkets()
        let putCalls = 0
        stubRequest({
            'GET /assets': () => catalog(catalogAssets),
            'GET /markets': () => markets.get(),
            'PUT /markets/{id}/parameters': () => {
                putCalls += 1
                return Promise.resolve(inactiveEth)
            },
        })
        const { client } = renderMarkets()
        const user = userEvent.setup()

        expect(await screen.findByText('ETH/USDT')).toBeDefined()
        await user.click(screen.getByRole('button', { name: 'Изменить ETH/USDT' }))
        expect(screen.getByRole('form', { name: 'Изменение рынка ETH/USDT' })).toBeDefined()

        markets.set([activeBtc, { ...inactiveEth, status: 'ACTIVE' }])
        await act(async () => {
            await client.invalidateQueries({ queryKey: marketKeys.markets() })
        })

        await waitFor(() => {
            expect(screen.queryByLabelText('Шаг цены')).toBeNull()
        })
        expect(putCalls).toBe(0)
        expect(screen.queryByText(/сохранён/)).toBeNull()
        expect(screen.getByRole('button', { name: 'Деактивировать ETH/USDT' })).toBeDefined()
        expect(screen.queryByRole('button', { name: 'Изменить ETH/USDT' })).toBeNull()
    })

    it('disables list actions and creation while the inline form is open without foreign pending or errors', async () => {
        const markets = resetMarkets()
        let mutationCalls = 0
        stubRequest({
            'GET /assets': () => catalog(catalogAssets),
            'GET /markets': () => markets.get(),
            'POST /markets': () => {
                mutationCalls += 1
                return Promise.resolve(inactiveEth)
            },
            'PUT /markets/{id}/parameters': () => {
                mutationCalls += 1
                return Promise.resolve(inactiveEth)
            },
            'PUT /markets/{id}/status': () => {
                mutationCalls += 1
                return Promise.resolve(activeBtc)
            },
        })
        const user = userEvent.setup()
        renderMarkets()

        expect(await screen.findByText('ETH/USDT')).toBeDefined()
        const create = screen.getByRole('button', { name: 'Создать рынок' })
        const edit = screen.getByRole('button', { name: 'Изменить ETH/USDT' })
        const activate = screen.getByRole('button', { name: 'Активировать ETH/USDT' })
        const deactivate = screen.getByRole('button', { name: 'Деактивировать BTC/USDT' })

        await user.click(edit)

        expect(screen.getByRole('form', { name: 'Изменение рынка ETH/USDT' })).toBeDefined()
        expect(create.hasAttribute('disabled')).toBe(true)
        expect(edit.hasAttribute('disabled')).toBe(true)
        expect(activate.hasAttribute('disabled')).toBe(true)
        expect(deactivate.hasAttribute('disabled')).toBe(true)
        expect(screen.queryByText('Сохранение…')).toBeNull()
        expect(screen.queryByRole('alert')).toBeNull()

        fireEvent.click(create)
        fireEvent.click(activate)
        fireEvent.click(deactivate)
        fireEvent.click(screen.getByRole('button', { name: 'Деактивировать BTC/USDT' }))
        expect(mutationCalls).toBe(0)
        expect(screen.getByRole('form', { name: 'Изменение рынка ETH/USDT' })).toBeDefined()
        expect(screen.queryByRole('form', { name: 'Новый рынок' })).toBeNull()
        expect(screen.queryByRole('alertdialog')).toBeNull()

        await user.click(screen.getByRole('button', { name: 'Отмена' }))
        expect(create.hasAttribute('disabled')).toBe(false)
        expect(edit.hasAttribute('disabled')).toBe(false)
        expect(activate.hasAttribute('disabled')).toBe(false)
        expect(deactivate.hasAttribute('disabled')).toBe(false)

        await user.click(create)
        expect(screen.getByRole('form', { name: 'Новый рынок' })).toBeDefined()
        expect(create.hasAttribute('disabled')).toBe(true)
        expect(edit.hasAttribute('disabled')).toBe(true)
        expect(activate.hasAttribute('disabled')).toBe(true)
        expect(deactivate.hasAttribute('disabled')).toBe(true)
    })

    it('blocks creation until assets load', async () => {
        const assets = deferred<unknown>()
        const markets = resetMarkets()
        let postCalls = 0
        stubRequest({
            'GET /assets': () => assets.promise,
            'GET /markets': () => markets.get(),
            'POST /markets': () => {
                postCalls += 1
                return Promise.resolve(inactiveEth)
            },
        })
        renderMarkets()

        const create = screen.getByRole('button', { name: 'Создать рынок' })
        expect(create.hasAttribute('disabled')).toBe(true)
        fireEvent.click(create)
        expect(screen.queryByRole('form', { name: 'Новый рынок' })).toBeNull()

        await act(async () => {
            assets.resolve(catalog(catalogAssets))
        })

        expect(await screen.findByText('ETH/USDT')).toBeDefined()
        expect(create.hasAttribute('disabled')).toBe(false)
        expect(postCalls).toBe(0)
    })

    it('preserves a stale edit form error when the 409 arrives before the list refreshes to ACTIVE', async () => {
        const markets = resetMarkets()
        const failure = new ApiError(409, 'MARKET_ACTIVE', 'active')
        let marketCalls = 0
        let finishRefresh!: (value: unknown) => void
        const refreshPending = new Promise((resolve) => {
            finishRefresh = resolve
        })
        stubRequest({
            'GET /assets': () => catalog(catalogAssets),
            'GET /markets': () => {
                marketCalls += 1
                if (marketCalls === 2) {
                    return refreshPending
                }

                return markets.get()
            },
            'PUT /markets/{id}/parameters': () => Promise.reject(failure),
        })
        const user = userEvent.setup()
        renderMarkets()

        expect(await screen.findByText('ETH/USDT')).toBeDefined()
        await user.click(screen.getByRole('button', { name: 'Изменить ETH/USDT' }))
        await user.click(screen.getByRole('button', { name: 'Сохранить' }))

        const alert = await screen.findByRole('alert')
        expect(alert.textContent).toBe(marketErrorMessage(failure))
        await waitFor(() => expect(marketCalls).toBe(2))

        markets.set([activeBtc, { ...inactiveEth, status: 'ACTIVE' }])
        await act(async () => {
            finishRefresh(markets.get())
            await refreshPending
        })

        await waitFor(() => {
            expect(screen.queryByRole('form')).toBeNull()
        })
        expect(screen.getByRole('alert').textContent).toBe(marketErrorMessage(failure))
        expect(screen.queryByText(/сохранён/)).toBeNull()
    })

    it('preserves a stale edit form error when the list refreshes to ACTIVE before the 409 response', async () => {
        const markets = resetMarkets()
        const put = deferred<Market>()
        const failure = new ApiError(409, 'MARKET_ACTIVE', 'active')
        let marketCalls = 0
        let finishRefresh!: (value: unknown) => void
        const refreshPending = new Promise((resolve) => {
            finishRefresh = resolve
        })
        stubRequest({
            'GET /assets': () => catalog(catalogAssets),
            'GET /markets': () => {
                marketCalls += 1
                if (marketCalls === 2) {
                    return refreshPending
                }

                return markets.get()
            },
            'PUT /markets/{id}/parameters': () => put.promise,
        })
        const { client } = renderMarkets()
        const user = userEvent.setup()

        expect(await screen.findByText('ETH/USDT')).toBeDefined()
        await user.click(screen.getByRole('button', { name: 'Изменить ETH/USDT' }))
        await user.click(screen.getByRole('button', { name: 'Сохранить' }))

        markets.set([activeBtc, { ...inactiveEth, status: 'ACTIVE' }])
        act(() => {
            void client.invalidateQueries({ queryKey: marketKeys.markets() })
        })
        await waitFor(() => expect(marketCalls).toBe(2))

        await act(async () => {
            finishRefresh(markets.get())
            await refreshPending
        })

        expect(screen.getByRole('form', { name: 'Изменение рынка ETH/USDT' })).toBeDefined()
        expect(screen.getByText('Сохранение…')).toBeDefined()
        expect(screen.queryByRole('alert')).toBeNull()

        await act(async () => {
            put.reject(failure)
            await put.promise.catch(() => undefined)
        })

        await waitFor(() => {
            expect(screen.queryByRole('form')).toBeNull()
        })
        expect(screen.getByRole('alert').textContent).toBe(marketErrorMessage(failure))
        expect(screen.queryByText(/сохранён/)).toBeNull()
    })

    it('does not show an error when a successful edit races with a stale-closing refresh', async () => {
        const markets = resetMarkets()
        const put = deferred<Market>()
        let marketCalls = 0
        let finishRefresh!: (value: unknown) => void
        const refreshPending = new Promise((resolve) => {
            finishRefresh = resolve
        })
        stubRequest({
            'GET /assets': () => catalog(catalogAssets),
            'GET /markets': () => {
                marketCalls += 1
                if (marketCalls === 2) {
                    return refreshPending
                }

                return markets.get()
            },
            'PUT /markets/{id}/parameters': () => put.promise,
        })
        const { client } = renderMarkets()
        const user = userEvent.setup()

        expect(await screen.findByText('ETH/USDT')).toBeDefined()
        await user.click(screen.getByRole('button', { name: 'Изменить ETH/USDT' }))
        await user.click(screen.getByRole('button', { name: 'Сохранить' }))

        markets.set([activeBtc, { ...inactiveEth, status: 'ACTIVE' }])
        act(() => {
            void client.invalidateQueries({ queryKey: marketKeys.markets() })
        })
        await waitFor(() => expect(marketCalls).toBe(2))
        await act(async () => {
            finishRefresh(markets.get())
            await refreshPending
        })

        markets.set([activeBtc, { ...inactiveEth, status: 'ACTIVE' }])
        await act(async () => {
            put.resolve(inactiveEth)
            await put.promise
        })

        expect(await screen.findByText('Рынок ETH/USDT сохранён')).toBeDefined()
        expect(screen.queryByRole('alert')).toBeNull()
        expect(screen.queryByRole('form')).toBeNull()
    })

    it('preserves a stale deactivation dialog error when the list refreshes to INACTIVE', async () => {
        const markets = resetMarkets()
        const failure = new ApiError(409, 'MARKET_HAS_OPEN_ORDERS', 'open orders')
        let marketCalls = 0
        let finishRefresh!: (value: unknown) => void
        const refreshPending = new Promise((resolve) => {
            finishRefresh = resolve
        })
        stubRequest({
            'GET /assets': () => catalog(catalogAssets),
            'GET /markets': () => {
                marketCalls += 1
                if (marketCalls === 2) {
                    return refreshPending
                }

                return markets.get()
            },
            'PUT /markets/{id}/status': () => Promise.reject(failure),
        })
        const user = userEvent.setup()
        renderMarkets()

        expect(await screen.findByText('BTC/USDT')).toBeDefined()
        await user.click(screen.getByRole('button', { name: 'Деактивировать BTC/USDT' }))
        const dialog = screen.getByRole('alertdialog', { name: /BTC\/USDT/ })
        await user.click(within(dialog).getByRole('button', { name: 'Деактивировать рынок' }))

        expect((await within(dialog).findByRole('alert')).textContent).toBe(
            marketErrorMessage(failure),
        )
        await waitFor(() => expect(marketCalls).toBe(2))

        markets.set([{ ...activeBtc, status: 'INACTIVE' }, inactiveEth])
        await act(async () => {
            finishRefresh(markets.get())
            await refreshPending
        })

        await waitFor(() => {
            expect(screen.queryByRole('alertdialog')).toBeNull()
        })
        expect(screen.getByRole('alert').textContent).toBe(marketErrorMessage(failure))
        expect(screen.queryByText(/деактивирован/)).toBeNull()
    })

    it('preserves a stale deactivation dialog error when the list refreshes to INACTIVE before the response', async () => {
        const markets = resetMarkets()
        const put = deferred<Market>()
        const failure = new ApiError(409, 'MARKET_HAS_OPEN_ORDERS', 'open orders')
        let marketCalls = 0
        let finishRefresh!: (value: unknown) => void
        const refreshPending = new Promise((resolve) => {
            finishRefresh = resolve
        })
        stubRequest({
            'GET /assets': () => catalog(catalogAssets),
            'GET /markets': () => {
                marketCalls += 1
                if (marketCalls === 2) {
                    return refreshPending
                }

                return markets.get()
            },
            'PUT /markets/{id}/status': () => put.promise,
        })
        const { client } = renderMarkets()
        const user = userEvent.setup()

        expect(await screen.findByText('BTC/USDT')).toBeDefined()
        await user.click(screen.getByRole('button', { name: 'Деактивировать BTC/USDT' }))
        const dialog = screen.getByRole('alertdialog', { name: /BTC\/USDT/ })
        await user.click(within(dialog).getByRole('button', { name: 'Деактивировать рынок' }))

        markets.set([{ ...activeBtc, status: 'INACTIVE' }, inactiveEth])
        act(() => {
            void client.invalidateQueries({ queryKey: marketKeys.markets() })
        })
        await waitFor(() => expect(marketCalls).toBe(2))
        await act(async () => {
            finishRefresh(markets.get())
            await refreshPending
        })

        expect(screen.getByRole('alertdialog', { name: /BTC\/USDT/ })).toBeDefined()
        expect(screen.getByText('Деактивация…')).toBeDefined()
        expect(screen.queryByRole('alert')).toBeNull()

        await act(async () => {
            put.reject(failure)
            await put.promise.catch(() => undefined)
        })

        await waitFor(() => {
            expect(screen.queryByRole('alertdialog')).toBeNull()
        })
        expect(screen.getByRole('alert').textContent).toBe(marketErrorMessage(failure))
        expect(screen.queryByText(/деактивирован/)).toBeNull()
    })

    it('clears a preserved stale error on the next successful action', async () => {
        const markets = resetMarkets()
        const failure = new ApiError(409, 'MARKET_ACTIVE', 'active')
        const deactivated: Market = { ...inactiveEth, status: 'INACTIVE' }
        stubRequest({
            'GET /assets': () => catalog(catalogAssets),
            'GET /markets': () => markets.get(),
            'PUT /markets/{id}/parameters': () => Promise.reject(failure),
            'PUT /markets/{id}/status': () => {
                markets.set([activeBtc, { ...inactiveEth, status: 'INACTIVE' }])
                return Promise.resolve(deactivated)
            },
        })
        const { client } = renderMarkets()
        const user = userEvent.setup()

        expect(await screen.findByText('ETH/USDT')).toBeDefined()
        await user.click(screen.getByRole('button', { name: 'Изменить ETH/USDT' }))
        await user.click(screen.getByRole('button', { name: 'Сохранить' }))
        expect((await screen.findByRole('alert')).textContent).toBe(marketErrorMessage(failure))

        markets.set([activeBtc, { ...inactiveEth, status: 'ACTIVE' }])
        await act(async () => {
            await client.invalidateQueries({ queryKey: marketKeys.markets() })
        })
        await waitFor(() => {
            expect(screen.queryByRole('form')).toBeNull()
        })
        expect(screen.getByRole('alert').textContent).toBe(marketErrorMessage(failure))

        await user.click(screen.getByRole('button', { name: 'Деактивировать ETH/USDT' }))
        const dialog = screen.getByRole('alertdialog', { name: /ETH\/USDT/ })
        await user.click(within(dialog).getByRole('button', { name: 'Деактивировать рынок' }))

        expect(await screen.findByText('Рынок ETH/USDT деактивирован')).toBeDefined()
        expect(screen.queryByRole('alert')).toBeNull()
    })

    it('guards against repeating activation and deactivation from stale list data after success', async () => {
        const markets = resetMarkets()
        const activated: Market = { ...inactiveEth, status: 'ACTIVE' }
        const deactivated: Market = { ...activeBtc, status: 'INACTIVE' }
        let putCalls = 0
        stubRequest({
            'GET /assets': () => catalog(catalogAssets),
            'GET /markets': () => markets.get(),
            'PUT /markets/{id}/status': (options) => {
                putCalls += 1
                if (options?.path?.id === '20') {
                    markets.set([activeBtc, activated])
                    return Promise.resolve(activated)
                }

                markets.set([deactivated, activated])
                return Promise.resolve(deactivated)
            },
        })
        const user = userEvent.setup()
        renderMarkets()

        expect(await screen.findByText('ETH/USDT')).toBeDefined()
        await user.click(screen.getByRole('button', { name: 'Активировать ETH/USDT' }))
        expect(await screen.findByText('Рынок ETH/USDT активирован')).toBeDefined()
        expect(putCalls).toBe(1)
        expect(screen.getAllByText('Активен')).toHaveLength(2)
        expect(screen.queryByRole('button', { name: 'Активировать ETH/USDT' })).toBeNull()

        await user.click(screen.getByRole('button', { name: 'Деактивировать BTC/USDT' }))
        const dialog = screen.getByRole('alertdialog', { name: /BTC\/USDT/ })
        await user.click(within(dialog).getByRole('button', { name: 'Деактивировать рынок' }))
        expect(await screen.findByText('Рынок BTC/USDT деактивирован')).toBeDefined()
        expect(putCalls).toBe(2)
        expect(screen.getByRole('button', { name: 'Активировать BTC/USDT' })).toBeDefined()
        expect(screen.queryByRole('button', { name: 'Деактивировать BTC/USDT' })).toBeNull()
        expect(screen.getByRole('button', { name: 'Деактивировать ETH/USDT' })).toBeDefined()
    })

    it('returns focus to the heading when the triggering action no longer exists', async () => {
        const markets = resetMarkets()
        stubRequest({
            'GET /assets': () => catalog(catalogAssets),
            'GET /markets': () => markets.get(),
        })
        const { client } = renderMarkets()
        const user = userEvent.setup()

        expect(await screen.findByText('ETH/USDT')).toBeDefined()
        await user.click(screen.getByRole('button', { name: 'Изменить ETH/USDT' }))
        expect(screen.getByRole('form', { name: 'Изменение рынка ETH/USDT' })).toBeDefined()

        markets.set([activeBtc, { ...inactiveEth, status: 'ACTIVE' }])
        await act(async () => {
            await client.invalidateQueries({ queryKey: marketKeys.markets() })
        })

        const heading = screen.getByRole('heading', { name: 'Рынки', level: 2 })
        await waitFor(() => {
            expect(screen.queryByRole('form')).toBeNull()
        })
        expect(document.activeElement).toBe(heading)
    })
})
