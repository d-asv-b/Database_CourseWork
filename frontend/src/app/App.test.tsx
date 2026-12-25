// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, expect, it, vi } from 'vitest'
import { AuthProvider } from '@/features/auth/session/AuthProvider'
import { App } from './App'

const tokens = () =>
    Response.json({ access_token: 'fixture', expires_in: 60, token_type: 'Bearer' })
const profile = (permissions: number) =>
    Response.json({
        name: 'Тест',
        email: 'test@example.org',
        id: '1',
        roles: ['TRADER'],
        permissions,
    })
const denied = () => new Response(null, { status: 401 })

function deferredResponse() {
    let finish!: (response: Response) => void
    const pending = new Promise<Response>((resolve) => {
        finish = resolve
    })

    return { pending, finish }
}

function setup(path: string, permissions?: number, initialResponse = denied()) {
    history.replaceState(null, '', path)
    const fetch = vi.fn<typeof globalThis.fetch>()
    if (permissions === undefined) {
        fetch.mockResolvedValueOnce(initialResponse)
    } else {
        fetch.mockResolvedValueOnce(tokens()).mockResolvedValueOnce(profile(permissions))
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

    return { fetch, user: userEvent.setup() }
}

afterEach(() => {
    cleanup()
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
    if (path.includes('/order-book?')) {
        return Response.json({ bids: [], asks: [], spread: null, last_price: null })
    }

    if (path.includes('/trades?') || path.includes('/candles?')) {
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
        String(url).includes('/markets/')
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

it.each(['/wallet', '/settings', '/admin'])('redirects a guest from %s to login', async (path) => {
    setup(path)

    await screen.findByRole('heading', { name: 'Вход' })
    expect(location.pathname).toBe('/login')
})

it.each(['/', '/login', '/register'])(
    'redirects a signed-in user from %s to trade',
    async (path) => {
        setup(path, 0)

        await screen.findByRole('heading', { name: 'Торговый терминал' })
        expect(location.pathname).toBe('/trade')
        expect(document.querySelector('nav a[href="/admin"]')).toBeNull()
    },
)

it('denies direct access to admin for traders', async () => {
    setup('/admin', 0)

    await screen.findByRole('heading', { name: /403/ })
    expect(location.pathname).toBe('/403')
})

it('uses permissions rather than role names', async () => {
    setup('/admin', 4)

    await screen.findByRole('heading', { name: 'Администрирование' })
    expect(document.querySelector('nav a[href="/admin"]')).not.toBeNull()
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
