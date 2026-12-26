import { expect, test, type Page, type Route } from '@playwright/test'

interface Asset {
    id: string
    symbol: string
    name: string
    decimals: number
}

interface Market {
    id: string
    base_asset_id: string
    quote_asset_id: string
    tick_size: string
    quantity_step: string
    min_quantity: string
    status: 'ACTIVE' | 'INACTIVE'
}

interface MarketError {
    code: string
    message: string
    correlation_id: string
}

const btcId = '9007199254740993'
const usdtId = '9007199254740995'
const ethId = '9007199254740997'
const activeMarketId = '10'
const inactiveMarketId = '20'
const createdMarketId = '30'

const assets: Asset[] = [
    { id: btcId, symbol: 'BTC', name: 'Bitcoin', decimals: 8 },
    { id: usdtId, symbol: 'USDT', name: 'Tether', decimals: 6 },
    { id: ethId, symbol: 'ETH', name: 'Ethereum', decimals: 18 },
]

const openOrdersError: MarketError = {
    code: 'MARKET_HAS_OPEN_ORDERS',
    message: 'Market has open orders.',
    correlation_id: 'e2e-markets',
}

function readJsonObject(request: { postDataJSON(): unknown }) {
    const body: unknown = request.postDataJSON()
    if (typeof body !== 'object' || body === null) {
        throw new Error('Тело запроса должно быть JSON-объектом')
    }
    return body as Record<string, unknown>
}

function readParameters(body: Record<string, unknown>) {
    const { tick_size, quantity_step, min_quantity } = body
    if (
        typeof tick_size !== 'string' ||
        typeof quantity_step !== 'string' ||
        typeof min_quantity !== 'string'
    ) {
        throw new Error('Некорректные торговые параметры рынка')
    }
    return { tick_size, quantity_step, min_quantity }
}

async function expectNoOverflow(page: Page) {
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320)
}

async function mockMarketsProfile(page: Page) {
    const user = {
        id: '1',
        email: 'admin@example.org',
        name: 'Тест',
        roles: ['TRADER'],
        permissions: 1,
    }

    await page.route('**/api/v1/**', (route) => {
        const { pathname } = new URL(route.request().url())
        if (pathname === '/api/v1/auth/refresh') {
            return route.fulfill({
                json: { access_token: 'fixture', expires_in: 60, token_type: 'Bearer' },
            })
        }
        if (pathname === '/api/v1/auth/me') {
            return route.fulfill({ json: user })
        }
        if (pathname === '/api/v1/accounts') {
            return route.fulfill({ json: [] })
        }
        if (pathname === '/api/v1/simulation/state') {
            return route.fulfill({ json: { state: 'STOPPED' } })
        }
        return route.fulfill({ json: { items: [], next_after: null, next_before: null } })
    })
}

function marketCard(page: Page, label: string) {
    return page
        .getByRole('listitem')
        .filter({ has: page.getByRole('heading', { level: 3, name: label, exact: true }) })
}

test('manages markets with error retry and dialog confirmation at 320px', async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 640 })

    const markets: Market[] = [
        {
            id: activeMarketId,
            base_asset_id: btcId,
            quote_asset_id: usdtId,
            tick_size: '0.01',
            quantity_step: '0.001',
            min_quantity: '0.001',
            status: 'ACTIVE',
        },
        {
            id: inactiveMarketId,
            base_asset_id: ethId,
            quote_asset_id: usdtId,
            tick_size: '0.05',
            quantity_step: '0.02',
            min_quantity: '0.1',
            status: 'INACTIVE',
        },
    ]
    const assetGets: string[] = []
    const marketGets: string[] = []
    const createBodies: Record<string, unknown>[] = []
    const puts: { path: string; body: Record<string, unknown> }[] = []
    let failDeactivate = true

    async function handleAssets(route: Route) {
        const request = route.request()
        const { pathname } = new URL(request.url())

        if (pathname === '/api/v1/assets' && request.method() === 'GET') {
            assetGets.push(pathname)
            await route.fulfill({ json: { items: assets, next_after: null } })
            return
        }

        await route.fallback()
    }

    async function handleMarkets(route: Route) {
        const request = route.request()
        const { pathname } = new URL(request.url())

        if (pathname === '/api/v1/markets' && request.method() === 'GET') {
            marketGets.push(pathname)
            await route.fulfill({ json: { items: markets, next_after: null } })
            return
        }

        if (pathname === '/api/v1/markets' && request.method() === 'POST') {
            const body = readJsonObject(request)
            createBodies.push(body)
            const parameters = readParameters(body)
            const { base_asset_id, quote_asset_id } = body
            if (typeof base_asset_id !== 'string' || typeof quote_asset_id !== 'string') {
                throw new Error('Некорректная пара активов рынка')
            }
            const created: Market = {
                id: createdMarketId,
                base_asset_id,
                quote_asset_id,
                ...parameters,
                status: 'INACTIVE',
            }
            markets.push(created)
            await route.fulfill({ status: 201, json: created })
            return
        }

        if (pathname.startsWith('/api/v1/markets/') && request.method() === 'PUT') {
            const body = readJsonObject(request)
            puts.push({ path: pathname, body })
            const [id, action] = pathname.slice('/api/v1/markets/'.length).split('/')
            const index = markets.findIndex((market) => market.id === id)
            if (index < 0) {
                await route.fulfill({
                    status: 404,
                    json: { ...openOrdersError, code: 'MARKET_NOT_FOUND' },
                })
                return
            }
            const current = markets[index]!

            if (action === 'parameters') {
                const updated: Market = { ...current, ...readParameters(body) }
                markets[index] = updated
                await route.fulfill({ json: updated })
                return
            }

            if (action === 'status') {
                if (body.status !== 'ACTIVE' && body.status !== 'INACTIVE') {
                    throw new Error('Некорректный статус рынка')
                }
                if (id === activeMarketId && body.status === 'INACTIVE' && failDeactivate) {
                    failDeactivate = false
                    await route.fulfill({ status: 409, json: openOrdersError })
                    return
                }
                const updated: Market = { ...current, status: body.status }
                markets[index] = updated
                await route.fulfill({ json: updated })
                return
            }
        }

        await route.fallback()
    }

    await mockMarketsProfile(page)
    await page.route('**/api/v1/assets**', handleAssets)
    await page.route('**/api/v1/markets**', handleMarkets)
    await page.goto('/admin/markets')

    await expect(page).toHaveURL('/admin/markets')
    await expect(page.getByRole('heading', { level: 2, name: 'Рынки', exact: true })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Изменить ETH/USDT', exact: true })).toBeVisible()
    await expect(
        page.getByRole('button', { name: 'Деактивировать BTC/USDT', exact: true }),
    ).toBeVisible()
    // StrictMode в dev-режиме монтирует страницу дважды и может отменить первую загрузку.
    expect(assetGets.length).toBeGreaterThan(0)
    expect(marketGets.length).toBeGreaterThan(0)
    const loadedAssetGets = assetGets.length
    const loadedMarketGets = marketGets.length
    await expectNoOverflow(page)

    await page.getByRole('button', { name: 'Создать рынок', exact: true }).click()
    const form = page.getByRole('form', { name: 'Новый рынок', exact: true })
    await expect(form).toBeVisible()
    await form.getByLabel('Базовый актив', { exact: true }).selectOption(ethId)
    await form.getByLabel('Котируемый актив', { exact: true }).selectOption(btcId)
    await form.getByLabel('Шаг цены', { exact: true }).fill('0.01')
    await form.getByLabel('Шаг количества', { exact: true }).fill('0.001')
    await form.getByLabel('Минимальное количество', { exact: true }).fill('0.01')
    await form.getByRole('button', { name: 'Сохранить', exact: true }).click()

    await expect(form).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'Изменить ETH/BTC', exact: true })).toBeVisible()
    await expect.poll(() => marketGets.length).toBeGreaterThan(loadedMarketGets)
    const afterCreateMarketGets = marketGets.length
    expect(assetGets.length).toBe(loadedAssetGets)
    expect(createBodies).toHaveLength(1)
    expect(createBodies[0]).toEqual({
        base_asset_id: ethId,
        quote_asset_id: btcId,
        tick_size: '0.01',
        quantity_step: '0.001',
        min_quantity: '0.01',
    })
    await expectNoOverflow(page)

    await page.getByRole('button', { name: 'Изменить ETH/USDT', exact: true }).click()
    const editForm = page.getByRole('form', { name: 'Изменение рынка ETH/USDT', exact: true })
    await expect(editForm).toBeVisible()
    const base = editForm.getByLabel('Базовый актив', { exact: true })
    const quote = editForm.getByLabel('Котируемый актив', { exact: true })
    await expect(base).toBeDisabled()
    await expect(base).toHaveValue(ethId)
    await expect(quote).toBeDisabled()
    await expect(quote).toHaveValue(usdtId)
    const tickSize = editForm.getByLabel('Шаг цены', { exact: true })
    const quantityStep = editForm.getByLabel('Шаг количества', { exact: true })
    const minQuantity = editForm.getByLabel('Минимальное количество', { exact: true })
    await expect(tickSize).toHaveValue('0.05')
    await expect(quantityStep).toHaveValue('0.02')
    await expect(minQuantity).toHaveValue('0.1')

    // 0.0000001 * 0.02 = 0.000000002 не кратно единице котируемого USDT (10^-6).
    await tickSize.fill('0.0000001')
    await minQuantity.fill('0.2')
    await editForm.getByRole('button', { name: 'Сохранить', exact: true }).click()
    await expect(
        editForm.getByText('Стоимость шага по цене тика превышает точность котируемого актива.', {
            exact: true,
        }),
    ).toBeVisible()
    expect(puts).toHaveLength(0)

    await tickSize.fill('0.01')
    await editForm.getByRole('button', { name: 'Сохранить', exact: true }).click()
    await expect(editForm).toHaveCount(0)
    await expect.poll(() => marketGets.length).toBeGreaterThan(afterCreateMarketGets)
    expect(assetGets.length).toBe(loadedAssetGets)
    expect(puts).toHaveLength(1)
    expect(puts[0]).toEqual({
        path: `/api/v1/markets/${inactiveMarketId}/parameters`,
        body: { tick_size: '0.01', quantity_step: '0.02', min_quantity: '0.2' },
    })
    expect(puts[0]?.body).not.toHaveProperty('base_asset_id')
    expect(puts[0]?.body).not.toHaveProperty('quote_asset_id')
    const editedCard = marketCard(page, 'ETH/USDT')
    await expect(editedCard.getByText('0.01', { exact: true })).toBeVisible()
    await expect(editedCard.getByText('0.2', { exact: true })).toBeVisible()

    await page.getByRole('button', { name: 'Деактивировать BTC/USDT', exact: true }).click()
    const dialog = page.getByRole('alertdialog')
    await expect(dialog).toBeVisible()
    await expect(dialog).toContainText('Деактивировать рынок BTC/USDT?')
    expect(puts).toHaveLength(1)
    await dialog.getByRole('button', { name: 'Отмена', exact: true }).click()
    await expect(dialog).toHaveCount(0)
    expect(puts).toHaveLength(1)
    const activeCard = marketCard(page, 'BTC/USDT')
    await expect(activeCard.getByText('Активен', { exact: true })).toBeVisible()

    await page.getByRole('button', { name: 'Деактивировать BTC/USDT', exact: true }).click()
    const confirmDialog = page.getByRole('alertdialog')
    const confirm = confirmDialog.getByRole('button', { name: 'Деактивировать рынок', exact: true })
    await confirm.click()
    await expect(confirmDialog).toBeVisible()
    await expect(confirmDialog.getByRole('alert')).toHaveText(
        'На рынке есть открытые заявки. Закройте их или дождитесь отмены и повторите',
    )
    expect(puts).toHaveLength(2)
    expect(puts[1]).toEqual({
        path: `/api/v1/markets/${activeMarketId}/status`,
        body: { status: 'INACTIVE' },
    })
    await expect(confirmDialog.getByRole('button', { name: 'Отмена', exact: true })).toBeVisible()
    await confirmDialog.getByRole('button', { name: 'Отмена', exact: true }).click()
    await expect(confirmDialog).toHaveCount(0)
    await expect(activeCard.getByText('Активен', { exact: true })).toBeVisible()
    await expect(activeCard.getByText('Неактивен', { exact: true })).toHaveCount(0)
    const deactivateBtn = page.getByRole('button', { name: 'Деактивировать BTC/USDT', exact: true })
    await expect(deactivateBtn).toBeVisible()

    await deactivateBtn.click()
    await expect(confirmDialog).toBeVisible()
    await confirm.click()
    await expect(confirmDialog).toHaveCount(0)
    expect(puts).toHaveLength(3)
    expect(puts[2]).toEqual({
        path: `/api/v1/markets/${activeMarketId}/status`,
        body: { status: 'INACTIVE' },
    })
    await expect(activeCard.getByText('Неактивен', { exact: true })).toBeVisible()
    await expect(
        activeCard.getByRole('button', { name: 'Активировать BTC/USDT', exact: true }),
    ).toBeVisible()

    await page.getByRole('button', { name: 'Активировать ETH/USDT', exact: true }).click()
    await expect(editedCard.getByText('Активен', { exact: true })).toBeVisible()
    await expect(
        editedCard.getByRole('button', { name: 'Деактивировать ETH/USDT', exact: true }),
    ).toBeVisible()
    await expect(
        editedCard.getByRole('button', { name: 'Изменить ETH/USDT', exact: true }),
    ).toHaveCount(0)
    expect(puts).toHaveLength(4)
    expect(puts[3]).toEqual({
        path: `/api/v1/markets/${inactiveMarketId}/status`,
        body: { status: 'ACTIVE' },
    })
    expect(assetGets.length).toBe(loadedAssetGets)
    await expectNoOverflow(page)
})
