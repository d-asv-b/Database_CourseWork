import { randomUUID } from 'node:crypto'
import { expect, test, type Locator, type Page } from '@playwright/test'
import { expectTerminal, register, submitLogin } from './session.js'

test('shows market data and restores panel sizes after reload', async ({ page }) => {
    const { password } = await register(page)
    // Другие сценарии могут уже совершить сделки в общей временной БД.
    await page.route('**/markets/*/trades?*', (route) =>
        route.fulfill({ json: { items: [], next_before: null } }),
    )
    await page.route('**/markets/*/candles?*', (route) => route.fulfill({ json: { items: [] } }))
    await submitLogin(page, password)
    await expectTerminal(page)
    const pair = page.getByRole('combobox', { name: 'Торговая пара' })
    await expect(pair.locator('option:checked')).toHaveText('BTC/USDT')
    await expect(page).toHaveURL(`/trade?market=${await pair.inputValue()}`)
    await expect(page.getByRole('button', { name: 'Информация о рынке' })).toBeVisible()
    const book = page.getByRole('region', { name: 'Стакан заявок' })
    await expect(book.getByText('30000', { exact: true })).toBeVisible()
    await expect(book.getByText('30100', { exact: true })).toBeVisible()
    await expect(page.getByText('Сделок пока нет')).toBeVisible()

    await expect(page.getByText('Нет сделок за этот период')).toBeVisible()

    for (const width of [320, 768, 1920]) {
        await page.setViewportSize({ width, height: 900 })
        if (width === 320) {
            await page.getByRole('tab', { name: 'Сделки' }).click()
            await expect(page.getByText('Сделок пока нет')).toBeVisible()
            await page.getByRole('tab', { name: 'Стакан' }).click()
        }
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
            width,
        )
    }

    const gap = await book.evaluate((node) => {
        const first = node.querySelector('li')!
        const header = node.querySelector('h2')!.nextElementSibling!
        return first.getBoundingClientRect().top - header.getBoundingClientRect().bottom
    })
    expect.soft(gap).toBeLessThanOrEqual(2)

    await page.route('**/markets/*/trades?*', (route) =>
        route.fulfill({
            json: {
                items: Array.from({ length: 50 }, (_, i) => ({
                    id: String(i + 1),
                    price: '30000',
                    quantity: '0.02',
                    executed_at: '2026-01-01T12:34:56Z',
                })),
                next_before: null,
            },
        }),
    )
    await page.reload()
    const table = page.getByRole('table', { name: 'Последние сделки' })
    await expect(table.locator('time').first()).toBeVisible()
    const clearance = await table.evaluate((node) => {
        const viewport = node.parentElement!
        const edge = viewport.getBoundingClientRect().right
        viewport.scrollTop = 80
        return {
            scroll: viewport.scrollTop,
            header: edge - node.querySelector('th:last-child')!.getBoundingClientRect().right,
            time: edge - node.querySelector('time')!.getBoundingClientRect().right,
        }
    })
    expect(clearance.scroll).toBeGreaterThan(0)
    expect(clearance.header).toBeGreaterThanOrEqual(12)
    expect(clearance.time).toBeGreaterThanOrEqual(12)
    await page.unroute('**/markets/*/trades?*')
    await checkMarketLayout(page)
})

async function checkMarketLayout(page: Page) {
    // Добавляем пустую пару только в браузере, не меняя общие данные тестовой БД.
    await page.route('**/api/v1/assets', async (route) => {
        const response = await route.fetch()
        const catalog = await response.json()
        catalog.items.push({ id: '999', symbol: 'ETH', name: 'Ethereum', decimals: 18 })
        await route.fulfill({ response, json: catalog })
    })
    await page.route('**/api/v1/markets', async (route) => {
        const response = await route.fetch()
        const catalog = await response.json()
        catalog.items.push({
            ...catalog.items[0],
            status: 'INACTIVE',
            id: '999',
            base_asset_id: '999',
            tick_size: '0.001',
            quantity_step: '0.01',
            min_quantity: '0.01',
        })
        await route.fulfill({ response, json: catalog })
    })
    await page.route('**/markets/999/order-book?*', (route) =>
        route.fulfill({ json: { asks: [], bids: [], spread: null, last_price: null } }),
    )
    await page.route('**/markets/999/trades?*', (route) =>
        route.fulfill({ json: { items: [], next_before: null } }),
    )
    await page.route('**/markets/999/candles?*', (route) => route.fulfill({ json: { items: [] } }))
    await page.reload()
    await expect(page.getByRole('button', { name: 'Информация о рынке' })).toBeVisible()
    const info = page.getByRole('button', { name: 'Информация о рынке' })
    await expect(page.getByText('Шаг цены')).toHaveCount(0)
    await info.click()
    await expect(page.getByText('0.01 USDT')).toBeVisible()
    await page.keyboard.press('Escape')
    await page.getByRole('combobox').selectOption('999')
    await expect(page.getByText('Стакан пуст')).toBeVisible()
    await expect(page.getByRole('button', { name: 'Купить ETH' })).toBeDisabled()
    await expect(page.getByText('Сделок пока нет')).toBeVisible()
    await info.click()
    await expect(page.getByText('0.001 USDT')).toBeVisible()
    await page.keyboard.press('Escape')

    const trades = page.getByRole('region', { name: 'Последние сделки' })
    const order = page.getByRole('heading', { name: 'Новая заявка' }).locator('..')
    const bottom = (element: typeof trades) =>
        element.evaluate((node) => node.getBoundingClientRect().bottom)
    expect(await bottom(trades)).toBe(await bottom(order))
    expect(await page.evaluate(() => document.documentElement.scrollHeight)).toBeLessThanOrEqual(
        900,
    )
    const chart = page.getByRole('heading', { name: 'График' }).locator('..')
    const width = () => chart.evaluate((node) => node.clientWidth)
    const original = await width()
    const divider = page.getByRole('separator', { name: 'Ширина графика' })
    const rect = await divider.boundingBox()
    if (!rect) {
        throw new Error('Нет разделителя графика')
    }
    await page.mouse.move(rect.x + rect.width / 2, rect.y + 80)
    await page.mouse.down()
    await page.mouse.move(rect.x - 100, rect.y + 80, { steps: 5 })
    await page.mouse.up()
    await expect.poll(width).toBeLessThan(original - 50)
    const resized = await width()
    const orders = page.getByRole('heading', { name: 'Мои ордера' }).locator('../..')
    const height = () => orders.evaluate((node) => node.clientHeight)
    const before = await height()
    await page.getByRole('separator', { name: 'Высота ордеров' }).press('ArrowUp')
    await expect.poll(height).toBeGreaterThan(before)
    const expanded = await height()

    await page.getByRole('button', { name: 'Свернуть ордера' }).click()
    await expect(page.getByRole('button', { name: 'Развернуть ордера' })).toBeVisible()
    await page.reload()
    await expect(page.getByRole('button', { name: 'Развернуть ордера' })).toBeVisible()
    await expect.poll(width).toBe(resized)
    await page.getByRole('button', { name: 'Развернуть ордера' }).click()
    await expect(page.getByRole('button', { name: 'Свернуть ордера' })).toBeVisible()
    await expect.poll(height).toBe(expanded)
    await divider.dblclick()
    await expect.poll(width).toBe(original)
    await divider.press('ArrowLeft')
    await expect.poll(width).toBeLessThan(original)
    await page.getByRole('button', { name: 'Сбросить расположение' }).click()
    await expect.poll(width).toBe(original)
    await expect(page.getByRole('button', { name: 'Свернуть ордера' })).toBeVisible()
}

test('keeps the spread and best levels in view in a compact workspace', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 640 })
    const { password } = await register(page)
    const levels = (step: number) =>
        Array.from({ length: 10 }, (_, index) => ({
            price: String(100 + (index + 1) * step),
            quantity: '1',
        }))

    await page.route('**/markets/*/order-book?*', (route) =>
        route.fulfill({
            json: {
                asks: levels(1),
                bids: levels(-1),
                spread: '2',
                last_price: '100',
                best_bid: '99',
                best_ask: '101',
            },
        }),
    )
    let updates = 0
    await page.route('**/markets/*/candles?*', (route) => {
        const params = new URL(route.request().url()).searchParams
        const end = Date.parse(params.get('to') ?? '')
        const step = (end - Date.parse(params.get('from') ?? '')) / 500
        const minute = params.get('interval') === '1m'
        if (minute) {
            updates++
        }
        const items = Array.from({ length: 30 }, (_, i) => ({
            start: new Date(end - (30 - i) * step).toISOString(),
            open: '49999.88',
            high: '50000.15',
            low: '49999.85',
            close: i % 2 ? '50000.15' : '49999.86',
            volume: minute && i === 29 ? String(updates + 10) : '5',
        }))
        return route.fulfill({ json: { items } })
    })
    await submitLogin(page, password)

    const book = page.getByRole('region', { name: 'Стакан заявок' })
    for (const text of ['101', 'Спред', '99']) {
        await expect(book.getByText(text, { exact: true })).toBeInViewport({ ratio: 0.99 })
    }

    const divider = page.getByRole('separator', { name: 'Ширина графика' })
    await divider.press('Home')
    const chart = page.getByRole('heading', { name: 'График' }).locator('..')
    await expect
        .poll(() => chart.evaluate((node) => node.getBoundingClientRect().width))
        .toBeGreaterThanOrEqual(479)
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
        1280,
    )

    const plot = page.getByRole('region', { name: 'График' })
    await expect(plot.locator('canvas').first()).toBeVisible()
    await plot.getByRole('button', { name: '1m', exact: true }).click()
    await expect(plot.getByText('V 11 BTC')).toBeVisible()
    await page.getByRole('button', { name: /Включить .* тему/ }).click()
    await expect(plot.locator('canvas').first()).toBeVisible()
    await expect(plot.getByText('V 12 BTC')).toBeVisible({ timeout: 15000 })
    for (const width of [390, 320]) {
        await page.setViewportSize({ width, height: 740 })
        await expect(page.getByRole('tab', { name: 'Стакан' })).toBeVisible()
        await expect(plot.locator('canvas').first()).toBeVisible()
        await expect(plot.getByText('H 50000.15')).toBeVisible()
        await expect
            .poll(() => page.evaluate(() => document.documentElement.scrollWidth))
            .toBeLessThanOrEqual(width)
    }
})

function makeOrderBook(asks: number, bids: number) {
    return {
        asks: Array.from({ length: asks }, (_, index) => ({
            price: String(101 + index),
            quantity: String(asks - index),
        })),
        bids: Array.from({ length: bids }, (_, index) => ({
            price: String(99 - index),
            quantity: String(bids - index),
        })),
        spread: '2',
        last_price: '100',
        best_bid: '99',
        best_ask: '101',
    }
}

async function readBookGeometry(book: Locator) {
    return book.evaluate((section) => {
        const bounds = (element: Element | null) => {
            if (!element) {
                throw new Error('Нет элемента стакана')
            }
            const rect = element.getBoundingClientRect()
            return { top: rect.top, bottom: rect.bottom, height: rect.height }
        }
        const levels = (label: string) => {
            const list = section.querySelector(`ul[aria-label="${label}"]`)
            if (!list) {
                throw new Error(`Нет списка ${label}`)
            }
            const scroller = list.parentElement!
            const rows = [...list.querySelectorAll('li')].map(bounds)
            return {
                scroller: bounds(scroller),
                clientHeight: scroller.clientHeight,
                scrollHeight: scroller.scrollHeight,
                scrollTop: scroller.scrollTop,
                overflowY: getComputedStyle(scroller).overflowY,
                firstRowTop: rows[0]!.top,
                bottom: Math.max(...rows.map((row) => row.bottom)),
            }
        }
        const header = section.querySelector('h2')!.nextElementSibling
        const spreadLabel = [...section.querySelectorAll('span')].find(
            (span) => span.textContent?.trim() === 'Спред',
        )
        const sectionBox = bounds(section)
        const asks = levels('Продажа')
        const bids = levels('Покупка')
        const spread = bounds(spreadLabel?.parentElement ?? null)
        const bestAsk = bounds(section.querySelector('[aria-label="Подставить цену 101"]'))
        const bestBid = bounds(section.querySelector('[aria-label="Подставить цену 99"]'))

        return {
            section: sectionBox,
            headerBottom: bounds(header).bottom,
            asks,
            bids,
            spread,
            bestAsk,
            bestBid,
            headerToAsk: asks.scroller.top - bounds(header).bottom,
            askFirstRow: asks.firstRowTop - bounds(header).bottom,
            askToSpread: spread.top - bestAsk.bottom,
            spreadToBid: bestBid.top - spread.bottom,
            bottomSpace: sectionBox.bottom - bids.bottom,
        }
    })
}

function expectBookEdges(geometry: Awaited<ReturnType<typeof readBookGeometry>>) {
    expect(geometry.headerToAsk).toBeGreaterThanOrEqual(-1)
    expect(geometry.headerToAsk).toBeLessThanOrEqual(2)
    expect(geometry.askToSpread).toBeGreaterThanOrEqual(-1)
    expect(geometry.askToSpread).toBeLessThanOrEqual(8)
    expect(geometry.spreadToBid).toBeGreaterThanOrEqual(-1)
    expect(geometry.spreadToBid).toBeLessThanOrEqual(8)
}

async function scrollBookList(book: Locator, label: string, to: 'start' | 'end') {
    await book.evaluate(
        (section, { label, to }) => {
            const list = section.querySelector(`ul[aria-label="${label}"]`)
            const scroller = list?.parentElement
            if (!scroller) {
                throw new Error(`Нет списка ${label}`)
            }
            scroller.scrollTop = to === 'start' ? 0 : scroller.scrollHeight
        },
        { label, to },
    )
}

test('packs the order book against its header when its panel grows', async ({ page }) => {
    await page.setViewportSize({ width: 1600, height: 1200 })
    const { password } = await register(page)
    let payload = makeOrderBook(10, 10)
    await page.route('**/markets/*/order-book?*', (route) => route.fulfill({ json: payload }))
    await page.route('**/markets/*/trades?*', (route) =>
        route.fulfill({ json: { items: [], next_before: null } }),
    )
    await page.route('**/markets/*/candles?*', (route) => route.fulfill({ json: { items: [] } }))
    await submitLogin(page, password)
    await expectTerminal(page)

    const book = page.getByRole('region', { name: 'Стакан заявок' })
    const divider = page.getByRole('separator', { name: 'Высота стакана' })
    const scenarios = [
        { name: '10 продаж, 10 покупок', asks: 10, bids: 10, fontSize: null },
        { name: '10 продаж, 1 покупка', asks: 10, bids: 1, fontSize: null },
        { name: '1 продажа, 10 покупок', asks: 1, bids: 10, fontSize: null },
        { name: '10 продаж, 10 покупок, шрифт 20px', asks: 10, bids: 10, fontSize: '20px' },
    ]

    for (const scenario of scenarios) {
        payload = makeOrderBook(scenario.asks, scenario.bids)
        await page.evaluate(() => localStorage.removeItem('trade.layout.v1'))
        await page.reload()
        await expectTerminal(page)
        await expect(book.getByText('Спред', { exact: true })).toBeVisible()
        if (scenario.fontSize) {
            await page.addStyleTag({
                content: `html { font-size: ${scenario.fontSize} !important; }`,
            })
        }
        const before = await readBookGeometry(book)
        expectBookEdges(before)
        if (before.asks.scrollHeight <= before.asks.clientHeight + 1) {
            expect(before.askFirstRow).toBeGreaterThanOrEqual(-1)
            expect(before.askFirstRow).toBeLessThanOrEqual(2)
        } else {
            expect(before.asks.scrollTop).toBeGreaterThan(0)
        }
        const handle = await divider.boundingBox()
        if (!handle) {
            throw new Error('Нет разделителя стакана')
        }
        await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2)
        await page.mouse.down()
        await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2 + 180, {
            steps: 10,
        })
        await page.mouse.up()
        await expect
            .poll(async () => (await readBookGeometry(book)).section.height)
            .toBeGreaterThan(before.section.height + 80)

        const after = await readBookGeometry(book)
        expectBookEdges(after)
        if (after.asks.scrollHeight <= after.asks.clientHeight + 1) {
            expect(after.askFirstRow).toBeGreaterThanOrEqual(-1)
            expect(after.askFirstRow).toBeLessThanOrEqual(2)
        }
        expect(after.bottomSpace).toBeGreaterThan(20)
        expect(after.asks.scrollHeight).toBeLessThanOrEqual(after.asks.clientHeight + 1)
        expect(after.bids.scrollHeight).toBeLessThanOrEqual(after.bids.clientHeight + 1)
        await expect(book.getByText('101', { exact: true })).toBeInViewport({ ratio: 0.99 })
        await expect(book.getByText('99', { exact: true })).toBeInViewport({ ratio: 0.99 })
    }

    await page.setViewportSize({ width: 1280, height: 640 })
    payload = makeOrderBook(40, 40)
    await page.evaluate(() => localStorage.removeItem('trade.layout.v1'))
    await page.reload()
    await expectTerminal(page)
    await expect(book.getByText('Спред', { exact: true })).toBeVisible()
    const compact = await readBookGeometry(book)
    expectBookEdges(compact)
    expect(compact.asks.overflowY).toBe('auto')
    expect(compact.bids.overflowY).toBe('auto')
    expect(compact.asks.scrollHeight).toBeGreaterThan(compact.asks.clientHeight + 100)
    expect(compact.bids.scrollHeight).toBeGreaterThan(compact.bids.clientHeight + 100)
    expect(compact.asks.scrollTop).toBeGreaterThan(0)
    await expect(book.getByText('101', { exact: true })).toBeInViewport({ ratio: 0.99 })
    await expect(book.getByText('Спред', { exact: true })).toBeInViewport({ ratio: 0.99 })
    await expect(book.getByText('99', { exact: true })).toBeInViewport({ ratio: 0.99 })

    await scrollBookList(book, 'Продажа', 'start')
    const topAsk = await book.evaluate((section) => {
        const list = section.querySelector('ul[aria-label="Продажа"]')!
        const scroller = list.parentElement!
        return {
            offset:
                list.querySelector('li')!.getBoundingClientRect().top -
                scroller.getBoundingClientRect().top,
            scrollTop: scroller.scrollTop,
        }
    })
    expect(topAsk.scrollTop).toBe(0)
    expect(Math.abs(topAsk.offset)).toBeLessThanOrEqual(1)
    payload = {
        ...payload,
        asks: [...payload.asks, { price: '141', quantity: '41' }],
        bids: [...payload.bids, { price: '59', quantity: '41' }],
    }
    await expect(book.getByText('141', { exact: true })).toHaveCount(1, { timeout: 10_000 })
    const manual = await readBookGeometry(book)
    expect(manual.asks.scrollTop).toBe(0)
    await expect(book.getByText('141', { exact: true })).toBeInViewport({ ratio: 0.99 })
    await scrollBookList(book, 'Продажа', 'end')
    await scrollBookList(book, 'Покупка', 'end')
    payload = {
        ...payload,
        asks: [...payload.asks, { price: '142', quantity: '42' }],
        bids: [...payload.bids, { price: '58', quantity: '42' }],
    }
    await expect(book.getByText('142', { exact: true })).toHaveCount(1, { timeout: 10_000 })
    const restored = await readBookGeometry(book)
    expect(
        restored.asks.scrollHeight - restored.asks.clientHeight - restored.asks.scrollTop,
    ).toBeLessThanOrEqual(1)
    await expect(book.getByText('101', { exact: true })).toBeInViewport({ ratio: 0.99 })
    await scrollBookList(book, 'Покупка', 'end')
    const bottomBid = await book.evaluate((section) => {
        const list = section.querySelector('ul[aria-label="Покупка"]')!
        const scroller = list.parentElement!
        const rows = [...list.querySelectorAll('li')]
        return (
            scroller.getBoundingClientRect().bottom -
            rows[rows.length - 1]!.getBoundingClientRect().bottom
        )
    })
    expect(Math.abs(bottomBid)).toBeLessThanOrEqual(1)
    await scrollBookList(book, 'Покупка', 'start')
    await expect(book.getByText('99', { exact: true })).toBeInViewport({ ratio: 0.99 })

    for (const [width, asks, bids] of [
        [768, 10, 1],
        [1024, 1, 10],
    ] as const) {
        await page.setViewportSize({ width, height: 1024 })
        payload = makeOrderBook(asks, bids)
        await page.evaluate(() => localStorage.removeItem('trade.layout.v1'))
        await page.reload()
        await expectTerminal(page)
        await expect(book.getByText('Спред', { exact: true })).toBeVisible()
        const tablet = await readBookGeometry(book)
        expectBookEdges(tablet)
        expect(tablet.askFirstRow).toBeGreaterThanOrEqual(-1)
        expect(tablet.askFirstRow).toBeLessThanOrEqual(2)
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
            width,
        )
        await expect(book.getByText('101', { exact: true })).toBeInViewport({ ratio: 0.99 })
        await expect(book.getByText('99', { exact: true })).toBeInViewport({ ratio: 0.99 })
    }
})

async function fundTrader(page: Page, balances: Record<string, string>) {
    const { password } = await register(page)
    const login = page.waitForResponse('**/auth/login')
    await submitLogin(page, password)
    const response = await login
    const { access_token } = await response.json()
    const headers = { Authorization: `Bearer ${access_token}` }
    const api = new URL('../', response.url())
    const catalog = await page.request.get(new URL('assets', api).href, { headers })
    expect(catalog.ok()).toBe(true)
    const { items }: { items: { id: string; symbol: string }[] } = await catalog.json()

    for (const [symbol, amount] of Object.entries(balances)) {
        const asset = items.find((item) => item.symbol === symbol)
        if (!asset) {
            throw new Error(`Нет актива ${symbol}`)
        }

        const transfer = await page.request.post(new URL('transfers', api).href, {
            headers: { ...headers, 'Idempotency-Key': randomUUID() },
            data: { asset_id: asset.id, direction: 'DEPOSIT', amount },
        })
        expect(transfer.status()).toBe(201)
        expect((await transfer.json()).status).toBe('COMPLETED')
    }

    await expectTerminal(page)
    await page.reload()
    await expectTerminal(page)
}

test('places all four order types through the terminal', async ({ page, browser, baseURL }) => {
    await fundTrader(page, { BTC: '0.1', USDT: '1000' })
    const form = page.getByRole('region', { name: 'Новая заявка' })
    const price = form.getByLabel('Цена', { exact: false })
    const quantity = form.getByLabel('Количество', { exact: false })
    const button = (name: string) => form.getByRole('button', { name, exact: true })
    const keys = new Set<string>()

    async function place(label: string, side: string, type: string) {
        const response = page.waitForResponse(
            (r) => r.url().endsWith('/orders') && r.request().method() === 'POST',
        )
        await button(label).click()
        const result = await response
        const body = result.request().postDataJSON()
        expect(body).toMatchObject({ side, order_type: type, quantity: '0.001' })
        expect(body.request_key).toBeTruthy()
        keys.add(body.request_key)
        expect(result.status()).toBe(201)
        const order = await result.json()
        await expect(form.getByRole('status')).toContainText(`№${order.id}`)
        await expect(quantity).toHaveValue('')

        return order
    }

    await expect(form.getByText('1000 USDT')).toBeVisible()
    await page.getByRole('button', { name: 'Подставить цену 30000', exact: true }).click()
    await expect(price).toHaveValue('30000')
    await quantity.fill('0.0001')
    await button('Купить BTC').click()
    await expect(form.getByText('Минимум: 0.001')).toBeVisible()
    await price.fill('29000')
    await quantity.fill('0.001')
    await expect(form.getByText('29 USDT')).toBeVisible()
    expect((await place('Купить BTC', 'BUY', 'LIMIT')).status).toBe('OPEN')
    await expect(form.getByText('971 USDT')).toBeVisible()
    await button('Продать').click()
    await expect(form.getByText('0.1 BTC', { exact: true })).toBeVisible()
    await price.fill('31000')
    await quantity.fill('0.001')
    expect((await place('Продать BTC', 'SELL', 'LIMIT')).status).toBe('OPEN')
    await button('MARKET').click()
    await expect(price).toHaveCount(0)
    await button('Купить').click()
    const budget = form.getByLabel(/Максимальный бюджет/)
    await budget.fill('30')
    await quantity.fill('0.001')
    expect((await place('Купить BTC', 'BUY', 'MARKET')).status).toBe('FILLED')
    await button('Продать').click()
    await expect(budget).toHaveCount(0)
    await quantity.fill('0.001')
    // Лучшая покупка принадлежит тому же трейдеру: движок не допускает самосделку.
    expect((await place('Продать BTC', 'SELL', 'MARKET')).status).toBe('CANCELED')
    expect(keys.size).toBe(4)

    const seller = await browser.newPage({ baseURL })
    try {
        await fundTrader(seller, { BTC: '0.01' })
        const sellForm = seller.getByRole('region', { name: 'Новая заявка' })
        await sellForm.getByRole('button', { name: 'Продать', exact: true }).click()
        await sellForm.getByRole('button', { name: 'MARKET' }).click()
        await sellForm.getByLabel(/^Количество/).fill('0.001')
        await sellForm.getByRole('button', { name: 'Продать BTC' }).click()

        await expect(sellForm.getByRole('status')).toContainText('Исполнена')
        await expect(sellForm.getByText('0.009 BTC', { exact: true })).toBeVisible()
        await page.bringToFront()
        await expect(form.getByText('0.101 BTC', { exact: true })).toBeVisible({ timeout: 12000 })
    } finally {
        await seller.close()
    }
})
