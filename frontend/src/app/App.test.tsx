// @vitest-environment jsdom
import { onlineManager, QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, expect, it, vi } from 'vitest'
import { AuthProvider } from '@/features/auth/session/AuthProvider'
import { readEntry } from '@/features/orders/recovery'
import type { Order } from '@/features/orders/types'
import { App } from './App'

const tokens = () =>
    Response.json({ access_token: 'fixture', expires_in: 60, token_type: 'Bearer' })
const profile = (permissions: number, id = '1', roles = ['TRADER']) =>
    Response.json({
        name: 'Тест',
        email: 'test@example.org',
        id,
        roles,
        permissions,
    })
const denied = () => new Response(null, { status: 401 })

let userIdSequence = 1000

function freshUserId() {
    userIdSequence += 1
    return String(userIdSequence)
}

function makeOrder(overrides: Partial<Order> = {}): Order {
    return {
        id: '123',
        market_id: '10',
        side: 'BUY',
        order_type: 'LIMIT',
        status: 'OPEN',
        quantity: '0.005',
        filled_quantity: '0',
        remaining_quantity: '0.005',
        price: '10.05',
        created_at: '2026-01-02T03:04:05Z',
        updated_at: null,
        matching_pending: false,
        ...overrides,
    }
}

function deferredResponse() {
    let finish!: (response: Response) => void
    const pending = new Promise<Response>((resolve) => {
        finish = resolve
    })

    return { pending, finish }
}

function setup(
    path: string,
    permissions?: number,
    initialResponse = denied(),
    userId = freshUserId(),
    roles = ['TRADER'],
) {
    history.replaceState(null, '', path)
    const fetch = vi.fn<typeof globalThis.fetch>()
    if (permissions === undefined) {
        fetch.mockResolvedValueOnce(initialResponse)
    } else {
        fetch
            .mockResolvedValueOnce(tokens())
            .mockResolvedValueOnce(profile(permissions, userId, roles))
    }

    vi.stubGlobal('matchMedia', (query: string) => ({
        matches: query === '(min-width: 48rem)',
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
    }))
    vi.stubGlobal('fetch', fetch)
    render(
        <QueryClientProvider client={new QueryClient()}>
            <AuthProvider>
                <App />
            </AuthProvider>
        </QueryClientProvider>,
    )

    return { fetch, user: userEvent.setup(), userId }
}

afterEach(() => {
    cleanup()
    // Каждый кейс работает под своим пользователем, поэтому память recovery не переносится.
    sessionStorage.clear()
    onlineManager.setOnline(true)
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
})

const market = {
    id: '10',
    base_asset_id: '1',
    quote_asset_id: '2',
    status: 'ACTIVE',
    tick_size: '0.0100',
    quantity_step: '0.001',
    min_quantity: '0.005',
}

const assets = [
    { id: '1', symbol: 'BTC' },
    { id: '2', symbol: 'USD' },
    { id: '3', symbol: 'ETH' },
]
const markets = [market, { ...market, id: '20', base_asset_id: '3', status: 'INACTIVE' }]

async function catalogResponse(url: RequestInfo | URL) {
    const path = String(url)
    if (path.endsWith('/accounts')) {
        return Response.json([])
    }
    if (path.endsWith('/simulation/state')) {
        return Response.json({ state: 'STOPPED' })
    }
    if (path.includes('/order-book?')) {
        return Response.json({ bids: [], asks: [], spread: null, last_price: null })
    }

    if (
        path.includes('/orders?') ||
        path.endsWith('/orders') ||
        path.includes('/trades?') ||
        path.includes('/candles?')
    ) {
        return Response.json({ items: [], next_before: null })
    }

    const items = String(url).endsWith('/assets') ? assets : markets

    return Response.json({ items, next_after: null })
}

function setupMarkets(path: string) {
    const { fetch, user } = setup(path, 0)
    fetch.mockImplementation(catalogResponse)

    return user
}

it('places best prices next to the spread and clears market data on pair change', async () => {
    const { fetch, user } = setup('/trade?market=10', 0)
    fetch.mockImplementation(async (url) => {
        const path = String(url)
        if (path.includes('/10/order-book?')) {
            return Response.json({
                asks: [
                    { price: '101', quantity: '2' },
                    { price: '102', quantity: '4' },
                ],
                bids: [{ price: '99', quantity: '1' }],
                best_bid: '99',
                best_ask: '101',
                last_price: '100.50',
                spread: '2.00',
            })
        }

        if (path.includes('/10/trades?')) {
            return Response.json({
                items: [
                    {
                        id: '1',
                        price: '100.50',
                        quantity: '0.12345678901234567891',
                        executed_at: '2026-01-01T12:34:56Z',
                    },
                ],
            })
        }

        return catalogResponse(url)
    })

    await screen.findByText('100.5 USD')
    expect(screen.getByText('99 USD')).toBeDefined()
    expect(screen.getByText('101 USD')).toBeDefined()
    expect(screen.getByText('2 USD')).toBeDefined()
    const book = await screen.findByRole('region', { name: 'Стакан заявок' })
    expect(book.textContent).toMatch(/102.*101.*Спред.*2.*99/)
    await screen.findByText('12:34:56')
    expect(screen.getByText('0.12345678901234567891')).toBeDefined()

    await user.selectOptions(screen.getByRole('combobox'), 'ETH/USD')
    await screen.findByText('Стакан пуст')
    await screen.findByText('Сделок пока нет')
    expect(screen.queryByText('100.5 USD')).toBeNull()
    expect(screen.queryByText('12:34:56')).toBeNull()
})

async function prepareBuy(userId?: string) {
    const { fetch, user, userId: id } = setup('/trade?market=10', 0, denied(), userId)
    fetch.mockImplementation(catalogResponse)

    await user.type(await screen.findByLabelText(/^Цена/), '10,05')
    await user.type(screen.getByLabelText(/^Количество/), '0.005')
    const submit = screen.getByRole('button', { name: 'Купить BTC' })

    return { fetch, user, submit, userId: id }
}

it('does not queue an offline order for reconnect', async () => {
    const { fetch, user, submit } = await prepareBuy()
    onlineManager.setOnline(false)
    await user.click(submit)
    await screen.findByText(/Нет подключения к сети/)
    onlineManager.setOnline(true)
    await user.click(screen.getByLabelText(/^Цена/))

    expect(fetch.mock.calls.some(([url]) => String(url).endsWith('/orders'))).toBe(false)
})

it('shows a local key generation failure without submitting', async () => {
    const { fetch, user, submit } = await prepareBuy()
    vi.spyOn(crypto, 'randomUUID').mockImplementation(() => {
        throw new Error('unavailable')
    })

    await user.click(submit)
    await screen.findByText(/Не удалось создать ключ заявки/)
    expect(fetch.mock.calls.some(([url]) => String(url).endsWith('/orders'))).toBe(false)
})

it('checks history before allowing an explicit replay of the same command', async () => {
    const { fetch, user, submit } = await prepareBuy()
    const commands: string[] = []
    const history = deferredResponse()
    fetch.mockImplementation(async (url, options) => {
        if (!String(url).endsWith('/orders')) {
            return catalogResponse(url)
        }

        if (options?.method === 'GET') {
            return (await history.pending).clone()
        }

        commands.push(String(options?.body))
        if (commands.length === 1) {
            throw new DOMException('timeout', 'TimeoutError')
        }

        return Response.json(makeOrder({ id: '123' }), { status: 201 })
    })

    await user.click(submit)
    const retry = await screen.findByRole('button', { name: 'Повторить ту же заявку' })
    expect(retry.hasAttribute('disabled')).toBe(true)
    expect(submit.hasAttribute('disabled')).toBe(true)
    expect(commands).toHaveLength(1)

    // При смене рынка форма размонтируется. Возврат не должен создавать новую команду.
    const marketSelect = screen.getByRole('combobox')
    await user.selectOptions(marketSelect, 'ETH/USD')
    await user.selectOptions(marketSelect, 'BTC/USD')
    const replay = await screen.findByRole('button', { name: 'Повторить ту же заявку' })
    expect(replay.hasAttribute('disabled')).toBe(true)

    history.finish(
        Response.json({
            items: [makeOrder({ id: '123' })],
            next_before: null,
        }),
    )
    await screen.findByText(/№123 · BUY/)
    await user.click(replay)
    await screen.findByText(/Заявка №123/)
    expect(commands).toHaveLength(2)
    expect(commands[1]).toBe(commands[0])
    expect(JSON.parse(commands[0] ?? '{}').request_key).toBeTruthy()
})

it('blocks duplicate submissions and preserves inputs after insufficient funds', async () => {
    const { fetch, user } = setup('/trade?market=10', 0)
    const { pending, finish } = deferredResponse()
    const orders = vi.fn(() => pending)
    fetch.mockImplementation(async (url) =>
        String(url).endsWith('/orders') ? orders() : catalogResponse(url),
    )

    await user.type(await screen.findByLabelText(/^Цена/), '10,05')
    await user.type(screen.getByLabelText(/^Количество/), '0.005')
    const submit = screen.getByRole('button', { name: 'Купить BTC' })
    await user.dblClick(submit)
    await screen.findByRole('button', { name: 'Отправка…' })
    expect(submit.hasAttribute('disabled')).toBe(true)
    expect(orders).toHaveBeenCalledTimes(1)

    finish(
        Response.json(
            { code: 'INSUFFICIENT_FUNDS', message: 'Insufficient funds', correlation_id: 'test' },
            { status: 422 },
        ),
    )
    await screen.findByText('Недостаточно доступных средств')
    expect(screen.getByDisplayValue('0.005')).toBeDefined()
    expect(screen.getByDisplayValue('10,05')).toBeDefined()
    expect(orders).toHaveBeenCalledTimes(1)
})

it('restores a pair from the URL and preserves other parameters on change', async () => {
    const user = setupMarkets('/trade?market=20&view=all')
    const select = await screen.findByRole('combobox', { name: 'Торговая пара' })
    expect(screen.getByText('Торги остановлены')).toBeDefined()
    const info = screen.getByRole('button', { name: 'Информация о рынке' })
    expect(screen.queryByText('Шаг цены')).toBeNull()
    await user.click(info)
    expect(screen.getByText('0.005 ETH')).toBeDefined()

    await user.keyboard('{Escape}')
    await user.selectOptions(select, 'BTC/USD')
    expect(location.search).toBe('?market=10&view=all')
    expect(screen.getByText('Торги открыты')).toBeDefined()
    await user.click(info)
    expect(screen.getByText('0.01 USD')).toBeDefined()
})

it('loads later asset and market pages before resolving the URL', async () => {
    const { fetch } = setup('/trade?market=20', 0)
    const pages = new Map<string, { items: unknown[]; next_after: string | null }>([
        ['assets', { items: assets.slice(0, 2), next_after: '2' }],
        ['assets?after=2', { items: assets.slice(2), next_after: null }],
        ['markets', { items: markets.slice(0, 1), next_after: '10' }],
        ['markets?after=10', { items: markets.slice(1), next_after: null }],
    ])

    fetch.mockImplementation(async (url) =>
        String(url).includes('/markets/') || String(url).endsWith('/accounts')
            ? catalogResponse(url)
            : Response.json(pages.get(String(url).split('/').pop() ?? '')),
    )

    await screen.findByDisplayValue('ETH/USD')
    expect(screen.getByRole('option', { name: 'BTC/USD' })).toBeDefined()
    expect(location.search).toBe('?market=20')
    expect(document.title).toBe('Торговый терминал · Биржа')
})

it.each(['terminal', 'menu'])('restores trade parameters after login via %s', async (entry) => {
    const { fetch, user } = setup('/trade?market=20&view=all')
    fetch
        .mockResolvedValueOnce(tokens())
        .mockResolvedValueOnce(profile(0))
        .mockImplementation(catalogResponse)

    if (entry === 'menu') {
        await user.click(await screen.findByRole('button', { name: 'Меню пользователя' }))
        await user.click(screen.getByRole('menuitem', { name: 'Войти' }))
    } else {
        await user.click(await screen.findByRole('link', { name: 'Войти для торговли' }))
    }

    await user.type(await screen.findByLabelText('Электронная почта'), 'test@example.org')
    await user.type(screen.getByLabelText('Пароль'), 'long test password')
    await user.click(screen.getByRole('button', { name: 'Войти' }))

    await screen.findByDisplayValue('ETH/USD')
    expect(location.search).toBe('?market=20&view=all')
})

it('replaces an unknown market with the first active pair', async () => {
    setupMarkets('/trade?market=missing')
    await screen.findByText('Торги открыты')
    expect(location.search).toBe('?market=10')
})

it('handles an empty market list', async () => {
    const { fetch } = setup('/trade', 0)
    fetch.mockImplementation(async () => Response.json({ items: [] }))
    await screen.findByText('Нет доступных рынков')
})

it.each(['/', '/trade'])('opens the public terminal for a guest at %s', async (path) => {
    const { user, fetch } = setup(path)

    await screen.findByRole('heading', { name: 'Торговый терминал' })
    await screen.findByRole('link', { name: 'Войти для торговли' })
    expect(fetch).toHaveBeenCalledTimes(1)
    await user.click(await screen.findByRole('button', { name: 'Меню пользователя' }))
    expect(location.pathname).toBe('/trade')
    expect(screen.getByRole('menuitem', { name: 'Войти' }).getAttribute('href')).toBe('/login')
    expect(screen.queryByRole('menuitem', { name: 'Кошелёк' })).toBeNull()
})

const adminSections = [
    { path: 'assets', label: 'Активы', bit: 2 },
    { path: 'markets', label: 'Рынки', bit: 1 },
    { path: 'simulation', label: 'Симуляция', bit: 8 },
]

const adminUrls = [
    '/admin',
    '/admin/analytics',
    ...adminSections.map(({ path }) => `/admin/${path}`),
]
// Счёт включает вход, профиль и запросы каталогов, которые открывает страница раздела.
const sectionCalls: Record<string, number> = { assets: 3, markets: 4, simulation: 3 }

const primaryNav = () => screen.getByRole('navigation', { name: 'Основная навигация' })
const adminNav = () => screen.getByRole('navigation', { name: 'Разделы управления' })
const navLabels = (nav: HTMLElement) =>
    within(nav)
        .getAllByRole('link')
        .map((link) => link.textContent)

it.each(['/wallet', '/settings', ...adminUrls])(
    'redirects a guest from %s to login',
    async (path) => {
        setup(path)

        await screen.findByRole('heading', { name: 'Вход' })
        expect(location.pathname).toBe('/login')
    },
)

it.each(['/', '/login', '/register'])(
    'redirects a signed-in user from %s to trade',
    async (path) => {
        setup(path, 0)

        await screen.findByRole('heading', { name: 'Торговый терминал' })
        expect(location.pathname).toBe('/trade')
        expect(within(primaryNav()).queryByRole('link', { name: 'Управление' })).toBeNull()
    },
)

it.each(adminUrls)('denies admin URL %s for a trader', async (path) => {
    const { fetch } = setup(path, 0)

    await screen.findByRole('heading', { name: /403/ })
    expect(location.pathname).toBe('/403')
    expect(within(primaryNav()).queryByRole('link', { name: 'Управление' })).toBeNull()
    expect(screen.queryByRole('navigation', { name: 'Разделы управления' })).toBeNull()
    expect(fetch.mock.calls.some(([url]) => String(url).endsWith('/assets'))).toBe(false)
})

it('grants only the three bit-based sections to a full mask without ADMIN', async () => {
    const { fetch } = setup('/admin', 15)
    fetch.mockImplementation(catalogResponse)

    await screen.findByRole('heading', { name: 'Управление' })
    await waitFor(() => expect(location.pathname).toBe('/admin/assets'))
    await screen.findByRole('heading', { name: 'Активы' })
    expect(navLabels(adminNav())).toEqual(['Активы', 'Рынки', 'Симуляция'])
    expect(within(primaryNav()).getByRole('link', { name: 'Управление' })).toBeDefined()
    expect(fetch).toHaveBeenCalledTimes(3)
})

it.each(['/admin/accounts'])(
    'treats removed admin URL %s as not found without API requests',
    async (path) => {
        const { fetch } = setup(path, 15, denied(), freshUserId(), ['ADMIN'])

        await screen.findByRole('heading', { name: /404/ })
        expect(location.pathname).toBe(path)
        expect(screen.queryByRole('heading', { name: 'Аналитика' })).toBeNull()
        expect(screen.queryByRole('heading', { name: 'Счета пользователей' })).toBeNull()
        expect(screen.queryByRole('navigation', { name: 'Разделы управления' })).toBeNull()
        expect(fetch).toHaveBeenCalledTimes(2)
    },
)

it.each(['/admin/accounts'])(
    'treats removed admin URL %s as not found for a guest without API requests',
    async (path) => {
        const { fetch } = setup(path)

        await screen.findByRole('heading', { name: /404/ })
        expect(location.pathname).toBe(path)
        expect(screen.queryByRole('heading', { name: 'Аналитика' })).toBeNull()
        expect(screen.queryByRole('heading', { name: 'Счета пользователей' })).toBeNull()
        expect(fetch).toHaveBeenCalledTimes(1)
    },
)

it('redirects the admin index to the first available section', async () => {
    const { fetch } = setup('/admin', 15, denied(), freshUserId(), ['ADMIN'])
    fetch.mockImplementation(catalogResponse)

    await screen.findByRole('heading', { name: 'Управление' })
    await waitFor(() => expect(location.pathname).toBe('/admin/assets'))
    await screen.findByRole('heading', { name: 'Активы' })
    expect(navLabels(adminNav())).toEqual([...adminSections.map(({ label }) => label), 'Аналитика'])
    expect(within(primaryNav()).getByRole('link', { name: 'Управление' })).toBeDefined()
    expect(fetch).toHaveBeenCalledTimes(3)
})

it('opens analytics alone for ADMIN without permission bits', async () => {
    const { fetch } = setup('/admin', 0, denied(), freshUserId(), ['ADMIN'])
    fetch.mockResolvedValueOnce(Response.json({ items: [] }))

    await screen.findByText('Нет данных по выбранным условиям.')
    expect(location.pathname).toBe('/admin/analytics')
    expect(navLabels(adminNav())).toEqual(['Аналитика'])
})

it('denies analytics even with all bits when the role is missing', async () => {
    const { fetch } = setup('/admin/analytics', 15)

    await screen.findByRole('heading', { name: /403/ })
    expect(fetch).toHaveBeenCalledTimes(2)
})

it('denies ReadAnyAccount alone and hides the admin menu', async () => {
    const { fetch } = setup('/admin', 4)

    await screen.findByRole('heading', { name: /403/ })
    expect(location.pathname).toBe('/403')
    expect(screen.queryByRole('navigation', { name: 'Разделы управления' })).toBeNull()
    expect(within(primaryNav()).queryByRole('link', { name: 'Управление' })).toBeNull()
    expect(fetch).toHaveBeenCalledTimes(2)
})

it('shows only sections available for partial admin rights', async () => {
    const { fetch } = setup('/admin', 2, denied(), freshUserId(), ['TRADER'])
    fetch.mockImplementation(catalogResponse)

    await screen.findByRole('heading', { name: 'Управление' })
    await waitFor(() => expect(location.pathname).toBe('/admin/assets'))
    await screen.findByRole('heading', { name: 'Активы' })
    expect(navLabels(adminNav())).toEqual(['Активы'])
    expect(
        within(adminNav()).getByRole('link', { name: 'Активы' }).getAttribute('aria-current'),
    ).toBe('page')
    expect(within(primaryNav()).getByRole('link', { name: 'Управление' })).toBeDefined()
    expect(fetch).toHaveBeenCalledTimes(3)
})

it.each(adminSections)(
    'opens $label directly for an administrator and marks its link active',
    async ({ path, label }) => {
        const { fetch } = setup(`/admin/${path}`, 15, denied(), freshUserId(), ['ADMIN'])
        fetch.mockImplementation(catalogResponse)

        await screen.findByRole('heading', { name: 'Управление' })
        await screen.findByRole('heading', { name: label })
        expect(navLabels(adminNav())).toEqual([
            ...adminSections.map((section) => section.label),
            'Аналитика',
        ])
        expect(
            within(adminNav()).getByRole('link', { name: label }).getAttribute('aria-current'),
        ).toBe('page')
        expect(fetch).toHaveBeenCalledTimes(sectionCalls[path] ?? 2)
    },
)

it('opens the asset registry with its create action for a permitted administrator', async () => {
    const { fetch } = setup('/admin/assets', 2)
    fetch.mockImplementation(catalogResponse)

    await screen.findByRole('heading', { name: 'Управление' })
    expect(await screen.findByRole('button', { name: 'Создать актив' })).toBeDefined()
    expect(screen.getByRole('heading', { name: 'Активы', level: 2 })).toBeDefined()
    expect(await screen.findByRole('table', { name: 'Справочник активов' })).toBeDefined()
    expect(fetch.mock.calls.filter(([url]) => String(url).endsWith('/assets'))).toHaveLength(1)
})

it('opens the market registry with both catalogs for a market manager', async () => {
    const { fetch } = setup('/admin/markets', 1)
    const assetsResponse = deferredResponse()
    const marketsResponse = deferredResponse()
    fetch.mockImplementation(async (url) => {
        const path = String(url)
        if (path.endsWith('/assets')) {
            return assetsResponse.pending
        }
        if (path.endsWith('/markets')) {
            return marketsResponse.pending
        }

        return catalogResponse(url)
    })

    await waitFor(() => {
        const urls = fetch.mock.calls.map(([url]) => String(url))
        expect(urls.some((url) => url.endsWith('/assets'))).toBe(true)
        expect(urls.some((url) => url.endsWith('/markets'))).toBe(true)
    })
    expect(await screen.findByRole('heading', { name: 'Рынки', level: 2 })).toBeDefined()
    expect(screen.getByRole('button', { name: 'Создать рынок' })).toBeDefined()

    assetsResponse.finish(Response.json({ items: assets, next_after: null }))
    marketsResponse.finish(Response.json({ items: markets, next_after: null }))
    const table = await screen.findByRole('table', { name: 'Справочник рынков' })
    expect(within(table).getByText('BTC/USD')).toBeDefined()
    expect(within(table).getByText('ETH/USD')).toBeDefined()
    expect(screen.queryByRole('button', { name: 'Создать актив' })).toBeNull()
    expect(screen.queryByRole('heading', { name: 'Активы' })).toBeNull()
})

it('opens the simulation console for a simulation manager and loads the initial state', async () => {
    const { fetch } = setup('/admin/simulation', 8)
    fetch.mockImplementation(catalogResponse)

    await screen.findByRole('heading', { name: 'Управление' })
    expect(await screen.findByRole('heading', { name: 'Симуляция', level: 2 })).toBeDefined()
    await screen.findByText('Остановлена')
    expect(screen.getByRole('button', { name: 'Запустить' }).hasAttribute('disabled')).toBe(false)
    expect(screen.getByRole('button', { name: 'Приостановить' }).hasAttribute('disabled')).toBe(
        true,
    )
    expect(screen.getByRole('button', { name: 'Возобновить' }).hasAttribute('disabled')).toBe(true)
    const stateCall = fetch.mock.calls.find(([url]) => String(url).endsWith('/simulation/state'))
    expect(stateCall?.[1]?.method).toBe('GET')
    expect(fetch.mock.calls.some(([url]) => String(url).includes('/simulation/start'))).toBe(false)
})

it('denies the simulation console without ManageSimulation and makes no simulation requests', async () => {
    const { fetch } = setup('/admin/simulation', 15 & ~8, denied(), freshUserId(), ['ADMIN'])

    await screen.findByRole('heading', { name: /403/ })
    expect(location.pathname).toBe('/403')
    expect(screen.queryByRole('heading', { name: 'Симуляция' })).toBeNull()
    const simulationCalls = fetch.mock.calls.filter(([url]) => String(url).includes('/simulation/'))
    expect(simulationCalls).toHaveLength(0)
    expect(
        fetch.mock.calls.some(
            ([url, options]) =>
                String(url).includes('/simulation/') &&
                (options?.method === undefined ||
                    options?.method === 'GET' ||
                    options?.method === 'POST'),
        ),
    ).toBe(false)
})

it('denies the assets page to a market manager and does not request assets for it', async () => {
    const { fetch } = setup('/admin/assets', 1)
    fetch.mockImplementation(catalogResponse)

    await screen.findByRole('heading', { name: /403/ })
    expect(location.pathname).toBe('/403')
    expect(fetch.mock.calls.some(([url]) => String(url).endsWith('/assets'))).toBe(false)
})

it.each(adminSections.filter(({ bit }) => bit > 0))(
    'blocks /admin/$path independently without mounting its content',
    async ({ path, label, bit }) => {
        setup(`/admin/${path}`, 15 & ~bit, denied(), freshUserId(), ['ADMIN'])

        await screen.findByRole('heading', { name: /403/ })
        expect(location.pathname).toBe('/403')
        expect(screen.queryByRole('heading', { name: label })).toBeNull()
        expect(screen.queryByRole('navigation', { name: 'Разделы управления' })).toBeNull()
    },
)

it('keeps the 403 page available for signed-in users', async () => {
    setup('/403', 0)

    await screen.findByRole('heading', { name: /403/ })
    expect(location.pathname).toBe('/403')
})

it('keeps the not-found page public', async () => {
    setup('/missing')

    await screen.findByRole('heading', { name: /404/ })
})

it('registers without sending confirmation, prefills email and logs in', async () => {
    const { fetch, user } = setup('/register')
    const password = 'long test password'
    const email = 'test@example.org'
    fetch
        .mockResolvedValueOnce(Response.json({ id: '1' }, { status: 201 }))
        .mockResolvedValueOnce(tokens())
        .mockResolvedValueOnce(profile(0))
        .mockImplementation(async () => Response.json({ items: [] }))

    await user.type(await screen.findByLabelText('Имя'), 'Тест')
    await user.type(screen.getByLabelText('Электронная почта'), email)
    await user.type(screen.getByLabelText('Пароль'), password)
    await user.type(screen.getByLabelText('Повторите пароль'), password)
    await user.click(screen.getByRole('button', { name: 'Создать аккаунт' }))

    await screen.findByRole('heading', { name: 'Вход' })
    expect(JSON.parse(String(fetch.mock.calls[1]?.[1]?.body))).toEqual({
        email,
        name: 'Тест',
        password,
    })
    expect(screen.getByDisplayValue(email)).toBeDefined()
    expect(JSON.stringify(history.state)).not.toContain(password)
    expect(location.search).toBe('')

    const field = screen.getByLabelText('Пароль')
    expect(field.getAttribute('type')).toBe('password')
    await user.click(screen.getByRole('button', { name: 'Показать пароль' }))
    expect(field.getAttribute('type')).toBe('text')
    await user.type(field, password)
    await user.click(screen.getByRole('button', { name: 'Войти' }))

    await screen.findByRole('heading', { name: 'Торговый терминал' })
    await screen.findByText('Нет доступных рынков')
    expect(
        fetch.mock.calls
            .slice(4)
            .map(([url]) => String(url).split('/').pop())
            .sort(),
    ).toEqual(['assets', 'markets'])
})

it('shows safe login errors and the server correlation ID', async () => {
    const { fetch, user } = setup('/login')
    fetch
        .mockResolvedValueOnce(denied())
        .mockResolvedValueOnce(
            new Response('private', { status: 503, headers: { 'X-Correlation-Id': 'trace-42' } }),
        )

    await user.type(await screen.findByLabelText('Электронная почта'), 'user@example.org')
    await user.type(screen.getByLabelText('Пароль'), 'test')
    await user.click(screen.getByRole('button', { name: 'Войти' }))
    await screen.findByText(/Неверная почта или пароль/)

    await user.click(screen.getByRole('button', { name: 'Войти' }))
    await screen.findByText(/trace-42/)
    expect(document.body.textContent).not.toContain('private')
})

it('keeps diagnostics available when session restoration fails', async () => {
    const { user } = setup('/server', undefined, new Response(null, { status: 503 }))

    await screen.findByRole('heading', { name: 'Подключение к серверу' })
    expect(screen.getByRole('link', { name: /health/ })).toBeDefined()
    expect(screen.getByRole('link', { name: /ready/ })).toBeDefined()

    await user.click(screen.getByRole('link', { name: 'Биржа — главная' }))
    await screen.findByRole('heading', { name: 'Не удалось восстановить сессию' })
})

it('explains a rejected profile after login and permits a second attempt', async () => {
    const { fetch, user } = setup('/login')
    fetch
        .mockResolvedValueOnce(tokens())
        .mockResolvedValueOnce(denied())
        .mockResolvedValueOnce(tokens())
        .mockResolvedValueOnce(profile(0))

    await user.type(await screen.findByLabelText('Электронная почта'), 'user@example.org')
    await user.type(screen.getByLabelText('Пароль'), 'test')
    await user.click(screen.getByRole('button', { name: 'Войти' }))

    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toContain('Сервер не подтвердил сессию')
    expect(location.pathname).toBe('/login')
    expect(fetch).toHaveBeenCalledTimes(3)

    await user.click(screen.getByRole('button', { name: 'Войти' }))
    await screen.findByRole('heading', { name: 'Торговый терминал' })
})

it('reports failed logout on diagnostics and retries logout instead of refresh', async () => {
    const { fetch, user } = setup('/server', 0)
    fetch
        .mockResolvedValueOnce(new Response(null, { status: 503 }))
        .mockResolvedValueOnce(new Response(null, { status: 204 }))

    await screen.findByText('Тест')
    await user.click(screen.getByRole('button', { name: 'Меню пользователя' }))
    await user.click(await screen.findByRole('menuitem', { name: 'Выйти' }))

    await screen.findByRole('heading', { name: 'Сервер не подтвердил выход' })
    await user.click(screen.getByRole('button', { name: 'Повторить выход' }))

    await screen.findByRole('heading', { name: 'Подключение к серверу' })
    expect(location.pathname).toBe('/server')
    expect(fetch).toHaveBeenCalledTimes(4)
    for (const [url] of fetch.mock.calls.slice(2)) {
        expect(String(url)).toMatch(/\/auth\/logout$/)
    }
})

it('blocks switching to registration until profile verification completes', async () => {
    const { fetch, user } = setup('/login')
    const { pending, finish } = deferredResponse()
    fetch.mockResolvedValueOnce(tokens()).mockReturnValueOnce(pending)

    await user.type(await screen.findByLabelText('Электронная почта'), 'test@example.org')
    await user.type(screen.getByLabelText('Пароль'), 'test')
    await user.click(screen.getByRole('button', { name: 'Войти' }))

    expect(fetch).toHaveBeenCalledTimes(3)
    expect(screen.getByText('Биржа').closest('a')).toBeNull()
    expect(screen.queryByRole('link', { name: 'Зарегистрироваться' })).toBeNull()
    await user.click(screen.getByText('Зарегистрироваться'))
    expect(location.pathname).toBe('/login')

    finish(denied())
    await screen.findByRole('alert')
    await user.click(screen.getByRole('link', { name: 'Зарегистрироваться' }))
    await screen.findByRole('heading', { name: 'Регистрация' })
})

it('blocks switching to login during registration and redirects after success', async () => {
    const { fetch, user } = setup('/register')
    const { pending, finish } = deferredResponse()
    fetch.mockReturnValueOnce(pending)

    await user.type(await screen.findByLabelText('Имя'), 'Тест')
    await user.type(screen.getByLabelText('Электронная почта'), 'test@example.org')
    await user.type(screen.getByLabelText('Пароль'), 'long test password')
    await user.type(screen.getByLabelText('Повторите пароль'), 'long test password')
    await user.click(screen.getByRole('button', { name: 'Создать аккаунт' }))

    expect(screen.getByText('Биржа').closest('a')).toBeNull()
    expect(screen.queryByRole('link', { name: 'Войти' })).toBeNull()
    await user.click(screen.getByText('Войти'))
    expect(location.pathname).toBe('/register')

    finish(Response.json({ id: '1' }, { status: 201 }))
    await screen.findByRole('heading', { name: 'Вход' })
    expect(screen.getByDisplayValue('test@example.org')).toBeDefined()
})

it('edits the form after an unknown outcome but repeats the immutable snapshot', async () => {
    const { fetch, user, submit } = await prepareBuy()
    const commands: string[] = []
    fetch.mockImplementation(async (url, options) => {
        if (!String(url).endsWith('/orders')) {
            return catalogResponse(url)
        }
        if (options?.method === 'GET') {
            return Response.json({ items: [], next_before: null })
        }
        commands.push(String(options?.body))
        if (commands.length === 1) {
            throw new DOMException('timeout', 'TimeoutError')
        }
        return Response.json(makeOrder({ id: '456' }), { status: 201 })
    })

    await user.click(submit)
    await screen.findByRole('button', { name: 'Повторить ту же заявку' })
    expect(screen.getAllByText(/Результат/)).toHaveLength(1)

    const price = screen.getByLabelText(/^Цена/) as HTMLInputElement
    expect(price.disabled).toBe(false)
    await user.clear(price)
    await user.type(price, '11,00')
    expect(screen.getAllByText(/Результат/)).toHaveLength(1)

    await user.selectOptions(screen.getByRole('combobox'), 'ETH/USD')
    const recovery = await screen.findByRole('region', { name: 'Восстановление заявки' })
    expect(within(recovery).getByText('BTC/USD')).toBeDefined()
    expect(screen.getAllByText(/Результат/)).toHaveLength(1)

    await screen.findByText(/Совпадений нет/)
    const retry = screen.getByRole('button', { name: 'Повторить ту же заявку' })
    expect(retry.hasAttribute('disabled')).toBe(false)
    await user.click(retry)

    const status = await screen.findByText(/Заявка №456/)
    expect(status.textContent).toContain('BTC/USD')
    expect(commands).toHaveLength(2)
    expect(commands[1]).toBe(commands[0])
    const first = JSON.parse(commands[0] ?? '{}')
    expect(first).toMatchObject({
        market_id: '10',
        side: 'BUY',
        order_type: 'LIMIT',
        quantity: '0.005',
        price: '10.05',
    })
    expect(first.request_key).toBeTruthy()
    expect(screen.queryByRole('region', { name: 'Восстановление заявки' })).toBeNull()
})

it('protects a single in-flight order across market changes and keeps its response', async () => {
    const { fetch, user } = setup('/trade?market=10', 0)
    const { pending, finish } = deferredResponse()
    const commands: string[] = []
    fetch.mockImplementation(async (url, options) => {
        if (String(url).endsWith('/orders') && options?.method === 'POST') {
            commands.push(String(options?.body))
            return pending
        }
        return catalogResponse(url)
    })

    await user.type(await screen.findByLabelText(/^Цена/), '10,05')
    await user.type(screen.getByLabelText(/^Количество/), '0.005')
    await user.click(screen.getByRole('button', { name: 'Купить BTC' }))
    await screen.findByRole('button', { name: 'Отправка…' })

    const marketSelect = screen.getByRole('combobox')
    await user.selectOptions(marketSelect, 'ETH/USD')
    await screen.findByText('Торги остановлены')
    await user.selectOptions(screen.getByRole('combobox'), 'BTC/USD')
    await screen.findByRole('button', { name: 'Отправка…' })
    expect(commands).toHaveLength(1)

    finish(Response.json(makeOrder({ id: '321' }), { status: 201 }))
    const status = await screen.findByText(/Заявка №321/)
    expect(status.textContent).toContain('BTC/USD')
    expect(commands).toHaveLength(1)
})

it('keeps recovery and invalidates orders after an in-flight market change fails', async () => {
    const { fetch, user } = setup('/trade?market=10', 0)
    let fail!: (error: unknown) => void
    const pending = new Promise<Response>((_, reject) => {
        fail = reject
    })
    fetch.mockImplementation(async (url, options) => {
        if (String(url).endsWith('/orders') && options?.method === 'POST') {
            return pending
        }
        return catalogResponse(url)
    })

    await user.type(await screen.findByLabelText(/^Цена/), '10,05')
    await user.type(screen.getByLabelText(/^Количество/), '0.005')
    await user.click(screen.getByRole('button', { name: 'Купить BTC' }))
    await screen.findByRole('button', { name: 'Отправка…' })
    await user.selectOptions(screen.getByRole('combobox'), 'ETH/USD')
    await screen.findByText('Торги остановлены')

    fail(new DOMException('timeout', 'TimeoutError'))
    const recovery = await screen.findByRole('region', { name: 'Восстановление заявки' })
    expect(within(recovery).getByText('BTC/USD')).toBeDefined()
    expect(screen.getAllByText(/Результат/)).toHaveLength(1)

    await waitFor(() =>
        expect(fetch.mock.calls.some(([url]) => String(url).includes('/accounts'))).toBe(true),
    )
})

it('switches to a new order only after confirmation and generates a new key', async () => {
    const { fetch, user, submit } = await prepareBuy()
    const commands: string[] = []
    fetch.mockImplementation(async (url, options) => {
        if (!String(url).endsWith('/orders')) {
            return catalogResponse(url)
        }
        if (options?.method === 'GET') {
            return Response.json({ items: [], next_before: null })
        }
        commands.push(String(options?.body))
        if (commands.length === 1) {
            throw new DOMException('timeout', 'TimeoutError')
        }
        return Response.json(makeOrder({ id: '99', price: '10.50' }), { status: 201 })
    })

    await user.click(submit)
    await screen.findByRole('button', { name: 'Повторить ту же заявку' })
    await screen.findByText(/Совпадений нет/)
    const dismiss = screen.getByRole('button', { name: 'Проверил, новая заявка' })
    expect(dismiss.hasAttribute('disabled')).toBe(false)
    await user.click(dismiss)

    expect(commands).toHaveLength(1)
    expect(screen.queryByRole('region', { name: 'Восстановление заявки' })).toBeNull()

    const price = screen.getByLabelText(/^Цена/) as HTMLInputElement
    await user.clear(price)
    await user.type(price, '10,50')
    const nextSubmit = screen.getByRole('button', { name: 'Купить BTC' })
    expect(nextSubmit.hasAttribute('disabled')).toBe(false)
    await user.click(nextSubmit)
    await screen.findByText(/Заявка №99/)

    expect(commands).toHaveLength(2)
    const first = JSON.parse(commands[0] ?? '{}')
    const second = JSON.parse(commands[1] ?? '{}')
    expect(second.request_key).not.toBe(first.request_key)
    expect(second.price).toBe('10.50')
    expect(second.quantity).toBe('0.005')
})

it('keeps the same key after an order request conflict', async () => {
    const { fetch, user, submit } = await prepareBuy()
    const commands: string[] = []
    fetch.mockImplementation(async (url, options) => {
        if (!String(url).endsWith('/orders')) {
            return catalogResponse(url)
        }
        if (options?.method === 'GET') {
            return Response.json({ items: [], next_before: null })
        }
        commands.push(String(options?.body))
        if (commands.length === 1) {
            return Response.json(
                {
                    code: 'ORDER_REQUEST_CONFLICT',
                    message: 'conflict',
                    correlation_id: 'test',
                },
                { status: 409 },
            )
        }
        return Response.json(makeOrder({ id: '77' }), { status: 201 })
    })

    await user.click(submit)
    await screen.findByText(/Ключ заявки/)
    const retry = await screen.findByRole('button', { name: 'Повторить ту же заявку' })
    expect(screen.getByRole('button', { name: 'Купить BTC' }).hasAttribute('disabled')).toBe(true)
    await screen.findByText(/Совпадений нет/)
    expect(retry.hasAttribute('disabled')).toBe(false)
    await user.click(retry)
    await screen.findByText(/Заявка №77/)

    expect(commands).toHaveLength(2)
    expect(JSON.parse(commands[1] ?? '{}').request_key).toBe(
        JSON.parse(commands[0] ?? '{}').request_key,
    )
})

it('treats a canceled order response as a result rather than a rejection', async () => {
    const { fetch, user, submit } = await prepareBuy()
    const commands: string[] = []
    fetch.mockImplementation(async (url, options) => {
        if (!String(url).endsWith('/orders')) {
            return catalogResponse(url)
        }
        if (options?.method === 'GET') {
            return Response.json({ items: [], next_before: null })
        }
        commands.push(String(options?.body))
        if (commands.length === 1) {
            return Response.json(
                makeOrder({ id: '88', status: 'CANCELED', remaining_quantity: '0' }),
                { status: 201 },
            )
        }
        return Response.json(makeOrder({ id: '89' }), { status: 201 })
    })

    await user.click(submit)
    await screen.findByText(/Заявка №88/)
    expect(screen.getByText(/Отменена/)).toBeDefined()
    expect(screen.queryByRole('region', { name: 'Восстановление заявки' })).toBeNull()
    expect(screen.queryByText(/Результат/)).toBeNull()

    await user.type(screen.getByLabelText(/^Количество/), '0.005')
    await user.click(screen.getByRole('button', { name: 'Купить BTC' }))
    await screen.findByText(/Заявка №89/)
    expect(JSON.parse(commands[1] ?? '{}').request_key).not.toBe(
        JSON.parse(commands[0] ?? '{}').request_key,
    )
})

it('refreshes the session after 401 on order submission without replaying POST', async () => {
    const { fetch, user, submit, userId } = await prepareBuy()
    const commands: string[] = []
    fetch.mockImplementation(async (url, options) => {
        const path = String(url)
        if (path.endsWith('/orders') && options?.method === 'POST') {
            commands.push(String(options?.body))
            return Response.json(
                { code: 'INVALID_TOKEN', message: 'Invalid session', correlation_id: 'test' },
                { status: 401 },
            )
        }
        if (path.endsWith('/auth/refresh')) {
            return tokens()
        }
        if (path.endsWith('/auth/me')) {
            return profile(0, userId)
        }
        return catalogResponse(url)
    })

    const start = fetch.mock.calls.length
    await user.click(submit)
    await screen.findByText('Сессия истекла. Обновите страницу.')

    const calls = fetch.mock.calls.slice(start)
    const orderPosts = calls.filter(
        ([url, options]) => String(url).endsWith('/orders') && options?.method === 'POST',
    )
    expect(orderPosts).toHaveLength(1)
    expect(commands).toHaveLength(1)
    expect(calls.some(([url]) => String(url).endsWith('/auth/refresh'))).toBe(true)
    expect(calls.some(([url]) => String(url).endsWith('/auth/me'))).toBe(true)
    expect(screen.queryByRole('button', { name: 'Повторить ту же заявку' })).toBeNull()
})

it('keeps the request key when a sent order gets SESSION_CLOSED', async () => {
    const { fetch, user, submit, userId } = await prepareBuy()
    const { pending, finish } = deferredResponse()
    const commands: string[] = []
    fetch.mockImplementation(async (url, options) => {
        const path = String(url)
        if (path.endsWith('/orders') && options?.method === 'POST') {
            commands.push(String(options?.body))
            return pending
        }
        if (path.endsWith('/auth/logout')) {
            return new Response(null, { status: 204 })
        }
        return catalogResponse(url)
    })

    await user.click(submit)
    await screen.findByRole('button', { name: 'Отправка…' })
    await user.click(screen.getByRole('button', { name: 'Меню пользователя' }))
    await user.click(await screen.findByRole('menuitem', { name: 'Выйти' }))
    await screen.findByRole('link', { name: 'Войти для торговли' })

    finish(Response.json(makeOrder({ id: '501' }), { status: 201 }))
    const storageId = `trade.attempt.${userId}`
    await waitFor(() => expect(readEntry(storageId).pending).toBe(false))

    const key = JSON.parse(commands[0] ?? '{}').request_key
    expect(commands).toHaveLength(1)
    expect(readEntry(storageId).attempt?.key).toBe(key)
    expect(JSON.parse(sessionStorage.getItem(storageId) ?? '{}').body.request_key).toBe(key)
})

it('does not transfer an unresolved order to another user', async () => {
    const first = await prepareBuy('1')
    first.fetch.mockImplementation(async (url, options) => {
        if (String(url).endsWith('/orders') && options?.method === 'POST') {
            throw new DOMException('timeout', 'TimeoutError')
        }
        return catalogResponse(url)
    })
    await first.user.click(first.submit)
    await screen.findByRole('button', { name: 'Повторить ту же заявку' })
    expect(sessionStorage.getItem('trade.attempt.1')).not.toBeNull()

    cleanup()
    const second = setup('/trade?market=10', 0, denied(), '2')
    second.fetch.mockImplementation(catalogResponse)
    await screen.findByLabelText(/^Цена/)

    expect(screen.queryByRole('region', { name: 'Восстановление заявки' })).toBeNull()
    expect(screen.queryByText(/Результат/)).toBeNull()
    await waitFor(() =>
        expect(screen.getByRole('button', { name: 'Купить BTC' }).hasAttribute('disabled')).toBe(
            false,
        ),
    )
    expect(sessionStorage.getItem('trade.attempt.2')).toBeNull()
    expect(sessionStorage.getItem('trade.attempt.1')).not.toBeNull()
})

it('loads the four ADMIN reports without rounding or leaking incompatible filters', async () => {
    const { fetch, user } = setup('/admin/analytics', 0, denied(), freshUserId(), ['ADMIN'])
    const start = '2026-12-25T10:00:00Z'
    const market_id = '9007199254740993'
    const amount = '10000000000000000000.00000000000000000001'
    const lastUrl = () => new URL(String(fetch.mock.calls.at(-1)?.[0]), 'http://localhost')
    const items = (row: object) => Response.json({ items: [row] })
    fetch.mockResolvedValueOnce(
        items({
            start,
            market_id,
            trade_count: '2',
            volume: '1',
            turnover: amount,
            low: '9',
            high: '15',
            vwap: '12',
        }),
    )

    await screen.findByText(amount)
    expect(lastUrl().pathname).toMatch(/analytics\/trades$/)
    expect(lastUrl().searchParams.get('from')).toMatch(/:00Z$/)

    fetch.mockResolvedValueOnce(
        items({
            start,
            market_id,
            status: 'FILLED',
            order_count: '2',
            avg_lifetime_seconds: '0.125',
        }),
    )
    await user.click(screen.getByRole('button', { name: 'Заявки' }))
    await screen.findByText('0.125')
    expect(lastUrl().pathname).toMatch(/analytics\/orders$/)

    fetch.mockResolvedValueOnce(
        items({ start, asset_id: '5', direction: 'WITHDRAW', transfer_count: '3', amount }),
    )
    await user.click(screen.getByRole('button', { name: 'Переводы' }))
    await screen.findByText('Вывод')
    expect(lastUrl().pathname).toMatch(/analytics\/transfers$/)
    expect(lastUrl().searchParams.has('market_id')).toBe(false)

    fetch.mockResolvedValueOnce(
        items({
            market_id,
            best_bid: '12',
            best_ask: null,
            spread: null,
            bid_depth: '1',
            ask_depth: '0',
        }),
    )
    await user.click(screen.getByRole('button', { name: 'Стакан' }))
    await screen.findByText(market_id)
    expect(screen.getAllByText('—')).toHaveLength(2)
    expect(lastUrl().pathname).toMatch(/analytics\/book$/)
    expect(lastUrl().searchParams.toString()).toBe('limit=26&offset=0')
})

it('requests the next analytics page and hides old data after a denial', async () => {
    const { fetch, user } = setup('/admin/analytics', 0, denied(), freshUserId(), ['ADMIN'])
    const rows = Array.from({ length: 26 }, (_, i) => ({
        market_id: String(i + 1),
        start: '2026-01-01T00:00:00Z',
        trade_count: '1',
        volume: '1',
        turnover: '1',
        low: '1',
        high: '1',
        vwap: '1',
    }))
    fetch.mockResolvedValueOnce(Response.json({ items: rows }))

    await screen.findByText('25')
    expect(screen.queryByText('26')).toBeNull()
    fetch.mockResolvedValueOnce(
        Response.json({ code: 'FORBIDDEN', message: 'Forbidden' }, { status: 403 }),
    )
    await user.click(screen.getByRole('button', { name: 'Далее' }))

    await screen.findByText('Нет доступа к аналитике.')
    expect(screen.queryByRole('table')).toBeNull()
    expect(String(fetch.mock.calls.at(-1)?.[0])).toContain('offset=25')
})
