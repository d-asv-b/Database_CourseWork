import { expect, test, type Page, type Route } from '@playwright/test'

interface Asset {
    id: string
    symbol: string
    name: string
    decimals: number
}

interface AssetError {
    code: string
    message: string
    correlation_id: string
}

const btcId = '9007199254740993'
const createdId = '9007199254740995'
const databaseError: AssetError = {
    code: 'DB_UNAVAILABLE',
    message: 'Каталог временно недоступен.',
    correlation_id: 'e2e-assets',
}

function readJsonObject(request: { postDataJSON(): unknown }) {
    const body: unknown = request.postDataJSON()
    if (typeof body !== 'object' || body === null) {
        throw new Error('Тело запроса должно быть JSON-объектом')
    }
    return body as Record<string, unknown>
}

function readDetails(body: Record<string, unknown>) {
    const { name, decimals } = body
    if (typeof name !== 'string' || typeof decimals !== 'number') {
        throw new Error('Некорректные название или точность актива')
    }
    return { name, decimals }
}

async function expectNoOverflow(page: Page) {
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320)
}

async function mockAssetsProfile(page: Page) {
    const user = {
        id: '1',
        email: 'admin@example.org',
        name: 'Тест',
        roles: ['TRADER'],
        permissions: 2,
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

test('creates and edits assets with error retry at 320px', async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 640 })

    const assets: Asset[] = [{ id: btcId, symbol: 'BTC', name: 'Bitcoin', decimals: 8 }]
    const createBodies: Record<string, unknown>[] = []
    const updates: { path: string; body: Record<string, unknown> }[] = []
    let failCreate = true

    async function handleAssets(route: Route) {
        const request = route.request()
        const { pathname } = new URL(request.url())

        if (pathname === '/api/v1/assets' && request.method() === 'GET') {
            await route.fulfill({ json: { items: assets, next_after: null } })
            return
        }

        if (pathname === '/api/v1/assets' && request.method() === 'POST') {
            const body = readJsonObject(request)
            createBodies.push(body)
            if (failCreate) {
                failCreate = false
                await route.fulfill({ status: 503, json: databaseError })
                return
            }
            const { name, decimals } = readDetails(body)
            if (typeof body.symbol !== 'string') {
                throw new Error('Некорректный символ актива')
            }
            const created: Asset = { id: createdId, symbol: body.symbol, name, decimals }
            assets.push(created)
            await route.fulfill({ status: 201, json: created })
            return
        }

        if (pathname.startsWith('/api/v1/assets/') && request.method() === 'PUT') {
            const body = readJsonObject(request)
            updates.push({ path: pathname, body })
            const id = pathname.slice('/api/v1/assets/'.length)
            const index = assets.findIndex((asset) => asset.id === id)
            if (index < 0) {
                await route.fulfill({
                    status: 404,
                    json: { ...databaseError, code: 'ASSET_NOT_FOUND' },
                })
                return
            }
            const current = assets[index]!
            const updated: Asset = { ...current, ...readDetails(body) }
            assets[index] = updated
            await route.fulfill({ json: updated })
            return
        }

        await route.fallback()
    }

    await mockAssetsProfile(page)
    await page.route('**/api/v1/assets**', handleAssets)
    await page.goto('/admin/assets')

    await expect(page).toHaveURL('/admin/assets')
    await expect(page.getByRole('heading', { level: 2, name: 'Активы', exact: true })).toBeVisible()
    const editBtc = page.getByRole('button', { name: 'Изменить BTC', exact: true })
    await expect(editBtc).toBeVisible()
    await expectNoOverflow(page)

    await page.getByRole('button', { name: 'Создать актив', exact: true }).click()
    const symbol = page.getByLabel('Символ', { exact: true })
    const name = page.getByLabel('Название', { exact: true })
    const decimals = page.getByLabel('Точность', { exact: true })
    await expect(symbol).toBeEditable()
    await symbol.fill('ETH')
    await name.fill('Ether')
    await decimals.fill('18')
    const save = page.getByRole('button', { name: 'Сохранить', exact: true })

    await save.click()
    await expect(page.getByRole('alert').first()).toBeVisible()
    expect(createBodies).toHaveLength(1)
    expect(createBodies[0]).toEqual({ symbol: 'ETH', name: 'Ether', decimals: 18 })

    const retry = page.getByRole('button', { name: 'Повторить', exact: true })
    const retryButton = (await retry.count()) > 0 ? retry : save
    await retryButton.click()

    await expect(page.getByRole('button', { name: 'Изменить ETH', exact: true })).toBeVisible()
    await expect(page.getByRole('form', { name: 'Новый актив' })).toHaveCount(0)
    expect(createBodies).toHaveLength(2)
    expect(createBodies[1]).toEqual(createBodies[0])
    await expectNoOverflow(page)

    await editBtc.click()
    const editSymbol = page.getByLabel('Символ', { exact: true })
    const editName = page.getByLabel('Название', { exact: true })
    const editDecimals = page.getByLabel('Точность', { exact: true })
    await expect(editSymbol).toHaveValue('BTC')
    await expect(editSymbol).not.toBeEditable()
    await expect(editName).toHaveValue('Bitcoin')
    await expect(editDecimals).toHaveValue('8')
    await editName.fill('Bitcoin Updated')
    await editDecimals.fill('6')
    await save.click()

    await expect(page.getByRole('form', { name: 'Изменение актива BTC' })).toHaveCount(0)
    await expect(page.getByText('Bitcoin Updated', { exact: true })).toBeVisible()
    expect(updates).toHaveLength(1)
    expect(updates[0]?.path).toBe(`/api/v1/assets/${btcId}`)
    expect(updates[0]?.body).toEqual({ name: 'Bitcoin Updated', decimals: 6 })
    expect(updates[0]?.body).not.toHaveProperty('symbol')

    await editBtc.click()
    await expect(page.getByLabel('Название', { exact: true })).toHaveValue('Bitcoin Updated')
    await expect(page.getByLabel('Точность', { exact: true })).toHaveValue('6')
    await page.getByRole('button', { name: 'Отмена', exact: true }).click()
    await expect(page.getByRole('form', { name: 'Изменение актива BTC' })).toHaveCount(0)
    await expect(editBtc).toBeVisible()
    await expectNoOverflow(page)
})
