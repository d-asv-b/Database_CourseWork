import { randomUUID } from 'node:crypto'
import { expect, test, type Page } from '@playwright/test'
import { expectTerminal, register, submitLogin } from './session.js'

test('shows market data and restores panel sizes after reload', async ({ page }) => {
    const { password } = await register(page)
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
            open: '100',
            high: '104',
            low: '98',
            close: i % 2 ? '103' : '99',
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
    await page.setViewportSize({ width: 320, height: 740 })
    await expect(plot.locator('canvas').first()).toBeVisible()
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320)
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
