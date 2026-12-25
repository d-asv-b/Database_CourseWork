// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { accountsKeys } from '@/features/accounts/hooks/queries'
import { marketKeys } from '@/features/market/hooks/queries'
import type { MarketPair } from '@/features/market/types'
import { ApiError } from '@/shared/api/error'
import { ordersKeys } from './hooks/queries'
import { OrdersBoard } from './components/OrdersBoard'
import type { Order } from './types'

const mocks = vi.hoisted(() => ({ request: vi.fn() }))

vi.mock('@/features/auth/session/useAuth', () => ({
    useAuth: () => ({ request: mocks.request }),
}))

const pair: MarketPair = {
    market: {
        id: '10',
        base_asset_id: '1',
        quote_asset_id: '2',
        status: 'ACTIVE',
        tick_size: '0.01',
        quantity_step: '0.001',
        min_quantity: '0.001',
    },
    base: 'BTC',
    quote: 'USD',
    baseName: 'Bitcoin',
    quoteName: 'Dollar',
    quoteDecimals: 2,
}

function makeOrder(overrides: Partial<Order> = {}): Order {
    return {
        id: '1',
        market_id: '10',
        side: 'BUY',
        order_type: 'LIMIT',
        status: 'OPEN',
        quantity: '0.12345678901234567891',
        filled_quantity: '0.00000000000000000001',
        remaining_quantity: '0.12345678901234567890',
        price: '101.250000000000000001',
        created_at: '2026-01-02T03:04:05Z',
        updated_at: null,
        matching_pending: false,
        ...overrides,
    }
}

type Page = { items: Order[]; next_before: string | null }

function listPage(openOnly: boolean, before?: string, overrides?: Partial<Order>): Page {
    if (openOnly) {
        const id = before ? '2' : '1'
        return {
            items: [
                makeOrder({
                    id,
                    status: before ? 'PARTIALLY_FILLED' : 'OPEN',
                    ...overrides,
                }),
            ],
            next_before: before ? null : '40',
        }
    }

    return {
        items: [
            makeOrder({ id: '11', status: 'OPEN', ...overrides }),
            makeOrder({ id: '12', status: 'PARTIALLY_FILLED' }),
            makeOrder({ id: '13', status: 'FILLED' }),
            makeOrder({ id: '14', status: 'CANCELED' }),
            makeOrder({ id: '15', status: 'REJECTED' }),
            makeOrder({ id: '16', status: 'OPEN', matching_pending: true }),
        ],
        next_before: before ? null : '70',
    }
}

function renderBoard() {
    const client = new QueryClient({
        defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    })

    return {
        client,
        ...render(
            <QueryClientProvider client={client}>
                <OrdersBoard pairs={[pair]} />
            </QueryClientProvider>,
        ),
    }
}

beforeEach(() => {
    mocks.request.mockReset()
})

afterEach(() => {
    cleanup()
})

describe('OrdersBoard', () => {
    it('loads open orders and shows exact amounts, all statuses and history pages', async () => {
        mocks.request.mockImplementation(async (method, endpoint, options) => {
            if (method === 'GET' && endpoint === '/orders') {
                const query = options?.query as { open_only?: boolean; before?: string } | undefined
                return listPage(query?.open_only === true, query?.before)
            }
            throw new Error(`unexpected ${method} ${endpoint}`)
        })

        const user = userEvent.setup()
        renderBoard()

        expect(await screen.findByText('BTC/USD')).toBeDefined()
        expect(
            screen.getByRole('tab', { name: 'Открытые ордера' }).getAttribute('aria-selected'),
        ).toBe('true')
        expect(mocks.request).toHaveBeenCalledWith(
            'GET',
            '/orders',
            expect.objectContaining({
                query: expect.objectContaining({ open_only: true, before: undefined }),
            }),
        )
        expect(screen.getByText('101.250000000000000001')).toBeDefined()
        expect(screen.getByText('0.12345678901234567891')).toBeDefined()
        expect(screen.getByText('0.00000000000000000001')).toBeDefined()
        expect(screen.getByText('0.1234567890123456789')).toBeDefined()
        const created = screen.getByText((_, node) => node?.tagName === 'TIME')
        expect(created.getAttribute('datetime')).toBe('2026-01-02T03:04:05Z')

        await user.click(screen.getByRole('button', { name: 'Вперёд' }))
        expect(await screen.findByText('Частично исполнен')).toBeDefined()
        expect(mocks.request).toHaveBeenCalledWith(
            'GET',
            '/orders',
            expect.objectContaining({
                query: expect.objectContaining({ open_only: true, before: '40' }),
            }),
        )
        expect(screen.getByRole('button', { name: 'Вперёд' }).hasAttribute('disabled')).toBe(true)

        await user.click(screen.getByRole('tab', { name: 'История' }))
        await screen.findByText('Отменён')
        expect(screen.getByText('Открыт')).toBeDefined()
        expect(screen.getByText('Исполнен')).toBeDefined()
        expect(screen.getByText('Отклонён')).toBeDefined()
        expect(screen.getByText('Обрабатывается')).toBeDefined()
        expect(screen.queryByTitle('Отменить ордер №16')).toBeNull()
        expect(screen.getByTitle('Отменить ордер №11')).toBeDefined()

        const historyCall = mocks.request.mock.calls.find(
            ([method, endpoint, options]) =>
                method === 'GET' &&
                endpoint === '/orders' &&
                (options as { query?: { open_only?: boolean } } | undefined)?.query?.open_only !==
                    true,
        )
        expect(historyCall).toBeDefined()
        expect(historyCall?.[2]).toEqual(
            expect.objectContaining({ query: expect.objectContaining({ before: undefined }) }),
        )

        await user.click(screen.getByRole('button', { name: 'Вперёд' }))
        await vi.waitFor(() => {
            expect(mocks.request).toHaveBeenCalledWith(
                'GET',
                '/orders',
                expect.objectContaining({
                    query: expect.objectContaining({ before: '70' }),
                }),
            )
        })
    })

    it('shows loading, empty and retryable error states', async () => {
        let finish!: (page: Page) => void
        const pending = new Promise<Page>((resolve) => {
            finish = resolve
        })
        mocks.request.mockReturnValueOnce(pending)

        renderBoard()
        expect(screen.getByText('Загрузка ордеров…')).toBeDefined()

        finish({ items: [], next_before: null })
        expect(await screen.findByText('Открытых ордеров нет')).toBeDefined()

        cleanup()
        mocks.request.mockReset()
        mocks.request.mockRejectedValueOnce(new ApiError(503, 'DB_UNAVAILABLE', 'unavailable'))
        const second = renderBoard()

        expect(await screen.findByText('Не удалось загрузить ордера')).toBeDefined()
        mocks.request.mockResolvedValueOnce({ items: [], next_before: null })
        const user = userEvent.setup()
        await user.click(screen.getByRole('button', { name: 'Повторить' }))
        expect(await screen.findByText('Открытых ордеров нет')).toBeDefined()
        expect(second.client).toBeDefined()
    })

    it('keeps back navigation when the next page fails to load without data', async () => {
        mocks.request.mockImplementation(async (method, endpoint, options) => {
            if (method === 'GET' && endpoint === '/orders') {
                const query = options?.query as { before?: string } | undefined
                if (query?.before === '40') {
                    throw new ApiError(503, 'DB_UNAVAILABLE', 'unavailable')
                }
                return { items: [makeOrder({ id: '1' })], next_before: '40' }
            }
            throw new Error(`unexpected ${method} ${endpoint}`)
        })

        const user = userEvent.setup()
        renderBoard()
        await screen.findByText('Открыт')

        await user.click(screen.getByRole('button', { name: 'Вперёд' }))
        expect(await screen.findByText('Не удалось загрузить ордера')).toBeDefined()
        expect(screen.getByRole('button', { name: 'Повторить' })).toBeDefined()
        const back = screen.getByRole('button', { name: 'Назад' })
        expect(back.hasAttribute('disabled')).toBe(false)

        await user.click(back)
        expect(await screen.findByText('Открыт')).toBeDefined()
    })

    it('loads order details through GET /orders/{id} and retries after an error', async () => {
        const order = makeOrder({ status: 'PARTIALLY_FILLED' })
        mocks.request.mockImplementation(async (method, endpoint) => {
            if (method === 'GET' && endpoint === '/orders') {
                return { items: [order], next_before: null }
            }
            if (method === 'GET' && endpoint === '/orders/{id}') {
                if (
                    mocks.request.mock.calls.filter(([, target]) => target === '/orders/{id}')
                        .length === 1
                ) {
                    throw new ApiError(503, 'DB_UNAVAILABLE', 'unavailable')
                }
                return {
                    ...order,
                    status: 'FILLED',
                    filled_quantity: order.quantity,
                    remaining_quantity: '0',
                }
            }
            throw new Error(`unexpected ${method} ${endpoint}`)
        })

        const user = userEvent.setup()
        renderBoard()
        await screen.findByText('Частично исполнен')

        await user.click(screen.getByRole('button', { name: 'Детали' }))
        expect(await screen.findByText('Не удалось загрузить детали ордера')).toBeDefined()
        expect(mocks.request).toHaveBeenCalledWith(
            'GET',
            '/orders/{id}',
            expect.objectContaining({ path: { id: '1' } }),
        )

        await user.click(screen.getByRole('button', { name: 'Повторить' }))
        const details = await screen.findByRole('region', { name: 'Детали ордера №1' })
        expect(await within(details).findByText('Исполнен')).toBeDefined()
        expect(within(details).getAllByText('0.12345678901234567891')).toHaveLength(2)
        expect(within(details).getByText('0')).toBeDefined()

        await user.click(within(details).getByRole('button', { name: 'Закрыть' }))
        expect(screen.queryByRole('region', { name: 'Детали ордера №1' })).toBeNull()
    })

    it('cancels once on double click and refreshes lists, balance and the order market book', async () => {
        let canceled = false
        let finish!: (order: Order) => void
        const deletion = new Promise<Order>((resolve) => {
            finish = resolve
        })
        let finishRefresh!: () => void
        const refresh = new Promise<void>((resolve) => {
            finishRefresh = resolve
        })
        let deletes = 0
        mocks.request.mockImplementation(async (method, endpoint, options) => {
            if (method === 'GET' && endpoint === '/orders') {
                if (canceled) {
                    await refresh
                }
                const query = options?.query as { open_only?: boolean } | undefined
                const order = makeOrder({
                    status: canceled ? 'CANCELED' : 'OPEN',
                    filled_quantity: canceled ? '0' : '0.00000000000000000001',
                })

                return {
                    items: query?.open_only === true && canceled ? [] : [order],
                    next_before: null,
                }
            }
            if (method === 'DELETE' && endpoint === '/orders/{id}') {
                deletes += 1
                expect(options?.path).toEqual({ id: '1' })
                return deletion
            }
            throw new Error(`unexpected ${method} ${endpoint}`)
        })

        const user = userEvent.setup()
        const { client } = renderBoard()
        const invalidate = vi.spyOn(client, 'invalidateQueries')
        await screen.findByText('Открыт')

        const cancel = screen.getByRole('button', { name: 'Отменить' })
        await user.dblClick(cancel)
        expect(deletes).toBe(1)
        expect(cancel.hasAttribute('disabled')).toBe(true)
        expect(cancel.textContent).toBe('Отмена…')

        canceled = true
        finish(makeOrder({ status: 'CANCELED' }))
        await screen.findByText('Ордер №1 отменён')
        expect(cancel.hasAttribute('disabled')).toBe(true)
        finishRefresh()
        expect(await screen.findByText('Открытых ордеров нет')).toBeDefined()
        expect(screen.queryByRole('button', { name: 'Отменить' })).toBeNull()

        await user.click(screen.getByRole('tab', { name: 'История' }))
        expect(await screen.findByText('Отменён')).toBeDefined()

        expect(invalidate).toHaveBeenCalledWith({ queryKey: ordersKeys.all })
        expect(invalidate).toHaveBeenCalledWith({ queryKey: accountsKeys.all })
        expect(invalidate).toHaveBeenCalledWith({
            queryKey: marketKeys.orderBook('10'),
        })
    })

    it('handles a cancel race with 409 and shows the refreshed final status in history', async () => {
        let state: Order['status'] = 'OPEN'
        mocks.request.mockImplementation(async (method, endpoint, options) => {
            if (method === 'GET' && endpoint === '/orders') {
                const query = options?.query as { open_only?: boolean } | undefined
                const order = makeOrder({ status: state })

                return {
                    items: query?.open_only === true && state !== 'OPEN' ? [] : [order],
                    next_before: null,
                }
            }
            if (method === 'DELETE' && endpoint === '/orders/{id}') {
                state = 'FILLED'
                throw new ApiError(409, 'INVALID_ORDER_STATE', 'order already finalized')
            }
            throw new Error(`unexpected ${method} ${endpoint}`)
        })

        const user = userEvent.setup()
        renderBoard()
        await screen.findByText('Открыт')

        await user.click(screen.getByRole('button', { name: 'Отменить' }))
        expect(
            await screen.findByText(
                'Ордер нельзя отменить: заявка уже исполнена или отменена либо обрабатывается на рынке',
            ),
        ).toBeDefined()
        expect(await screen.findByText('Открытых ордеров нет')).toBeDefined()
        expect(screen.queryByRole('button', { name: 'Отменить' })).toBeNull()

        await user.click(screen.getByRole('tab', { name: 'История' }))
        expect(await screen.findByText('Исполнен')).toBeDefined()
        expect(screen.queryByRole('button', { name: 'Отменить' })).toBeNull()
    })

    it('renders details in one row directly under the selected order and closes on repeat click', async () => {
        const orders = [makeOrder({ id: '1' }), makeOrder({ id: '2' }), makeOrder({ id: '3' })]
        mocks.request.mockImplementation(async (method, endpoint, options) => {
            if (method === 'GET' && endpoint === '/orders') {
                return { items: orders, next_before: null }
            }
            if (method === 'GET' && endpoint === '/orders/{id}') {
                const id = (options as { path: { id: string } }).path.id
                return orders.find((order) => order.id === id)
            }
            throw new Error(`unexpected ${method} ${endpoint}`)
        })

        const user = userEvent.setup()
        renderBoard()
        await screen.findAllByText('Открыт')

        const row = (id: string) =>
            screen.getByTitle(`Детали ордера №${id}`).closest('tr') as HTMLTableRowElement
        const detailsRow = (id: string) =>
            screen
                .getByRole('region', { name: `Детали ордера №${id}` })
                .closest('tr') as HTMLTableRowElement

        await user.click(screen.getByTitle('Детали ордера №2'))
        await screen.findByRole('region', { name: 'Детали ордера №2' })

        expect(row('2').nextElementSibling).toBe(detailsRow('2'))
        expect(detailsRow('2').nextElementSibling).toBe(row('3'))
        expect(row('1').nextElementSibling).toBe(row('2'))
        expect(detailsRow('2').querySelector('td')?.getAttribute('colspan')).toBe('10')
        expect(screen.getAllByRole('region', { name: /Детали ордера/ })).toHaveLength(1)

        await user.click(screen.getByTitle('Детали ордера №2'))
        expect(screen.queryByRole('region', { name: 'Детали ордера №2' })).toBeNull()
        expect(row('2').nextElementSibling).toBe(row('3'))
        expect(screen.getByTitle('Детали ордера №2').getAttribute('aria-expanded')).toBe('false')
    })

    it('keeps only one order expanded and closes details from the close button', async () => {
        const orders = [makeOrder({ id: '1' }), makeOrder({ id: '2' }), makeOrder({ id: '3' })]
        mocks.request.mockImplementation(async (method, endpoint, options) => {
            if (method === 'GET' && endpoint === '/orders') {
                return { items: orders, next_before: null }
            }
            if (method === 'GET' && endpoint === '/orders/{id}') {
                const id = (options as { path: { id: string } }).path.id
                return orders.find((order) => order.id === id)
            }
            throw new Error(`unexpected ${method} ${endpoint}`)
        })

        const user = userEvent.setup()
        renderBoard()
        await screen.findAllByText('Открыт')

        const row = (id: string) =>
            screen.getByTitle(`Детали ордера №${id}`).closest('tr') as HTMLTableRowElement

        await user.click(screen.getByTitle('Детали ордера №1'))
        await screen.findByRole('region', { name: 'Детали ордера №1' })

        await user.click(screen.getByTitle('Детали ордера №3'))
        const details = await screen.findByRole('region', { name: 'Детали ордера №3' })

        expect(screen.queryByRole('region', { name: 'Детали ордера №1' })).toBeNull()
        expect(screen.getAllByRole('region', { name: /Детали ордера/ })).toHaveLength(1)
        expect(row('2').nextElementSibling).toBe(row('3'))
        expect(row('3').nextElementSibling).toBe(details.closest('tr'))

        await user.click(within(details).getByRole('button', { name: 'Закрыть' }))
        expect(screen.queryByRole('region', { name: 'Детали ордера №3' })).toBeNull()
        expect(row('3').nextElementSibling).toBeNull()
    })

    it('renders an icon-only close button with accessible name and closes from keyboard', async () => {
        const orders = [makeOrder({ id: '1' })]
        mocks.request.mockImplementation(async (method, endpoint, options) => {
            if (method === 'GET' && endpoint === '/orders') {
                return { items: orders, next_before: null }
            }
            if (method === 'GET' && endpoint === '/orders/{id}') {
                const id = (options as { path: { id: string } }).path.id
                return orders.find((order) => order.id === id)
            }
            throw new Error(`unexpected ${method} ${endpoint}`)
        })

        const user = userEvent.setup()
        renderBoard()
        await screen.findAllByText('Открыт')

        await user.click(screen.getByTitle('Детали ордера №1'))
        const details = await screen.findByRole('region', { name: 'Детали ордера №1' })
        const close = within(details).getByRole('button', { name: 'Закрыть' })

        expect(close.getAttribute('aria-label')).toBe('Закрыть')
        expect(close.getAttribute('title')).toBe('Закрыть')
        expect(close.textContent).toBe('')
        const icon = close.querySelector('svg')
        expect(icon).not.toBeNull()
        expect(icon?.classList.contains('lucide-x')).toBe(true)
        expect(icon?.getAttribute('aria-hidden')).toBe('true')

        close.focus()
        expect(document.activeElement).toBe(close)
        await user.keyboard('{Enter}')
        expect(screen.queryByRole('region', { name: 'Детали ордера №1' })).toBeNull()

        await user.click(screen.getByTitle('Детали ордера №1'))
        const reopened = await screen.findByRole('region', { name: 'Детали ордера №1' })
        const closeAgain = within(reopened).getByRole('button', { name: 'Закрыть' })
        closeAgain.focus()
        await user.keyboard(' ')
        expect(screen.queryByRole('region', { name: 'Детали ордера №1' })).toBeNull()
    })

    it('clears details when changing pages and does not reopen them on return', async () => {
        const orders = [makeOrder({ id: '1' }), makeOrder({ id: '2' }), makeOrder({ id: '3' })]
        mocks.request.mockImplementation(async (method, endpoint, options) => {
            if (method === 'GET' && endpoint === '/orders') {
                const query = (options as { query?: { before?: string } }).query
                return query?.before === '40'
                    ? { items: [orders[2]], next_before: null }
                    : { items: orders.slice(0, 2), next_before: '40' }
            }
            if (method === 'GET' && endpoint === '/orders/{id}') {
                const id = (options as { path: { id: string } }).path.id
                return orders.find((order) => order.id === id)
            }
            throw new Error(`unexpected ${method} ${endpoint}`)
        })

        const user = userEvent.setup()
        renderBoard()
        await screen.findByTitle('Детали ордера №1')

        await user.click(screen.getByTitle('Детали ордера №1'))
        await screen.findByRole('region', { name: 'Детали ордера №1' })

        await user.click(screen.getByRole('button', { name: 'Вперёд' }))
        await screen.findByTitle('Детали ордера №3')
        expect(screen.queryByRole('region', { name: /Детали ордера/ })).toBeNull()
        expect(screen.getByTitle('Детали ордера №3').getAttribute('aria-expanded')).toBe('false')

        await user.click(screen.getByRole('button', { name: 'Назад' }))
        await screen.findByTitle('Детали ордера №1')
        expect(screen.queryByRole('region', { name: /Детали ордера/ })).toBeNull()
        expect(screen.getByTitle('Детали ордера №1').getAttribute('aria-expanded')).toBe('false')
    })

    it('clears details when changing tabs', async () => {
        mocks.request.mockImplementation(async (method, endpoint, options) => {
            if (method === 'GET' && endpoint === '/orders') {
                const query = (options as { query?: { open_only?: boolean } }).query
                return {
                    items: [makeOrder({ status: query?.open_only === true ? 'OPEN' : 'CANCELED' })],
                    next_before: null,
                }
            }
            if (method === 'GET' && endpoint === '/orders/{id}') {
                return makeOrder({ status: 'OPEN' })
            }
            throw new Error(`unexpected ${method} ${endpoint}`)
        })

        const user = userEvent.setup()
        renderBoard()
        await screen.findByText('Открыт')

        await user.click(screen.getByTitle('Детали ордера №1'))
        await screen.findByRole('region', { name: 'Детали ордера №1' })

        await user.click(screen.getByRole('tab', { name: 'История' }))
        await screen.findByText('Отменён')
        expect(screen.queryByRole('region', { name: /Детали ордера/ })).toBeNull()
        expect(screen.getByTitle('Детали ордера №1').getAttribute('aria-expanded')).toBe('false')

        await user.click(screen.getByRole('tab', { name: 'Открытые ордера' }))
        await screen.findByText('Открыт')
        expect(screen.queryByRole('region', { name: /Детали ордера/ })).toBeNull()
        expect(screen.getByTitle('Детали ордера №1').getAttribute('aria-expanded')).toBe('false')
    })

    it('removes details when the selected order disappears after deletion', async () => {
        let deleted = false
        mocks.request.mockImplementation(async (method, endpoint, options) => {
            if (method === 'GET' && endpoint === '/orders') {
                return {
                    items: deleted ? [makeOrder({ id: '2' })] : [makeOrder({ id: '1' })],
                    next_before: null,
                }
            }
            if (method === 'GET' && endpoint === '/orders/{id}') {
                const id = (options as { path: { id: string } }).path.id
                return makeOrder({ id })
            }
            if (method === 'DELETE' && endpoint === '/orders/{id}') {
                deleted = true
                return makeOrder({ id: '1', status: 'CANCELED' })
            }
            throw new Error(`unexpected ${method} ${endpoint}`)
        })

        const user = userEvent.setup()
        renderBoard()
        await screen.findByTitle('Детали ордера №1')

        await user.click(screen.getByTitle('Детали ордера №1'))
        const details = await screen.findByRole('region', { name: 'Детали ордера №1' })

        await user.click(within(details).getByRole('button', { name: 'Отменить' }))
        await screen.findByTitle('Детали ордера №2')
        expect(screen.queryByRole('region', { name: /Детали ордера/ })).toBeNull()
        expect(screen.getByTitle('Детали ордера №2').getAttribute('aria-expanded')).toBe('false')
        expect(screen.getByText('Ордер №1 отменён')).toBeDefined()
    })
})
