import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { expect, test, type APIRequestContext, type Page } from '@playwright/test'
import { expectTerminal, register, submitLogin } from './session.js'

interface Asset {
    id: string
    symbol: string
}

interface Market {
    id: string
    base_asset_id: string
    quote_asset_id: string
    status: string
}

interface OrderRequest {
    market_id: string
    side: string
    order_type: string
    quantity: string
    price: string
    request_key: string
}

interface OrderResult {
    id: string
    status: string
}

interface Order {
    id: string
    market_id: string
    side: string
    order_type: string
    status: string
    quantity: string
    filled_quantity: string
    remaining_quantity: string
    price: string | null
}

interface OrderPage {
    items: Order[]
    next_before: string | null
}

const authHeaders = (token: string) => ({ Authorization: `Bearer ${token}` })

function endpoint(api: URL, path: string) {
    return new URL(path, api).href
}

async function waitRetry(response: { headers(): Record<string, string> }) {
    const seconds = Number(response.headers()['retry-after'])
    if (!Number.isInteger(seconds) || seconds < 1 || seconds > 60) {
        throw new Error('Некорректный Retry-After')
    }

    test.setTimeout(test.info().timeout + seconds * 1000)
    await delay(seconds * 1000)
}

async function login(page: Page, password: string) {
    async function submit() {
        const pending = page.waitForResponse(
            (response) =>
                response.request().method() === 'POST' && response.url().endsWith('/auth/login'),
        )
        await submitLogin(page, password)
        return pending
    }

    let response = await submit()
    if (response.status() === 429) {
        await waitRetry(response)
        response = await submit()
    }
    expect(response.status()).toBe(200)
    return response
}

async function deposit(
    request: APIRequestContext,
    api: URL,
    token: string,
    assetId: string,
    amount: string,
) {
    const response = await request.post(endpoint(api, 'transfers'), {
        headers: { ...authHeaders(token), 'Idempotency-Key': randomUUID() },
        data: { asset_id: assetId, direction: 'DEPOSIT', amount },
    })
    expect(response.status()).toBe(201)
    expect(((await response.json()) as { status: string }).status).toBe('COMPLETED')
}

async function getOrders(request: APIRequestContext, api: URL, token: string) {
    const response = await request.get(endpoint(api, 'orders'), {
        headers: authHeaders(token),
    })
    expect(response.status()).toBe(200)
    return (await response.json()) as OrderPage
}

test('keeps an unknown result, checks orders and replays the same command explicitly', async ({
    page,
    request,
}) => {
    test.setTimeout(90_000)

    const { password } = await register(page)
    const loginResponse = await login(page, password)
    const { access_token: token } = (await loginResponse.json()) as { access_token: string }
    const api = new URL('../', loginResponse.url())
    await expectTerminal(page)

    const assetsResponse = await request.get(endpoint(api, 'assets'), {
        headers: authHeaders(token),
    })
    expect(assetsResponse.status()).toBe(200)
    const { items: assets } = (await assetsResponse.json()) as { items: Asset[] }
    const btc = assets.find((asset) => asset.symbol === 'BTC')
    const usdt = assets.find((asset) => asset.symbol === 'USDT')
    if (!btc || !usdt) {
        throw new Error('Нет активов BTC/USDT')
    }

    const marketsResponse = await request.get(endpoint(api, 'markets'), {
        headers: authHeaders(token),
    })
    expect(marketsResponse.status()).toBe(200)
    const { items: markets } = (await marketsResponse.json()) as { items: Market[] }
    const market = markets.find(
        (item) =>
            item.base_asset_id === btc.id &&
            item.quote_asset_id === usdt.id &&
            item.status === 'ACTIVE',
    )
    if (!market) {
        throw new Error('Нет активного рынка BTC/USDT')
    }

    await deposit(request, api, token, usdt.id, '1000')

    const form = page.getByRole('region', { name: 'Новая заявка' })
    await expect(form.getByText('1000 USDT', { exact: true })).toBeVisible({ timeout: 15000 })
    await form.getByRole('button', { name: 'Купить', exact: true }).click()
    await form.getByRole('button', { name: 'LIMIT', exact: true }).click()
    const price = form.getByLabel('Цена', { exact: false })
    const quantity = form.getByLabel('Количество', { exact: false })
    await price.fill('25000')
    await quantity.fill('0.001')

    const submitted: OrderRequest[] = []
    const replays: { status: number; result: OrderResult }[] = []
    let originalId = ''

    await page.route('**/api/v1/orders*', async (route) => {
        const req = route.request()
        const url = new URL(req.url())
        if (req.method() !== 'POST' || url.pathname !== '/api/v1/orders') {
            await route.continue()
            return
        }

        submitted.push(req.postDataJSON() as OrderRequest)
        const response = await route.fetch()

        if (submitted.length === 1) {
            expect(response.status()).toBe(201)
            const result = (await response.json()) as OrderResult
            originalId = result.id
            expect(originalId).toBeTruthy()
            await route.abort('failed')
            return
        }

        const result = (await response.json()) as OrderResult
        replays.push({ status: response.status(), result })
        await route.fulfill({ response, json: result })
    })

    await form.getByRole('button', { name: 'Купить BTC', exact: true }).click()

    await expect(
        page.getByText('Результат неизвестен. Проверьте список ордеров', { exact: true }),
    ).toBeVisible({ timeout: 15000 })
    await expect(form.getByText(/BTC\/USDT/).first()).toBeVisible()
    await expect(form.getByText(new RegExp(`№\\s*${originalId}(?!\\d)`)).first()).toBeVisible({
        timeout: 15000,
    })

    expect(submitted).toHaveLength(1)
    const firstBody = submitted[0]!
    expect(firstBody).toMatchObject({
        market_id: market.id,
        side: 'BUY',
        order_type: 'LIMIT',
        quantity: '0.001',
        price: '25000',
    })
    expect(firstBody.request_key).toBeTruthy()

    const beforeRetry = await getOrders(request, api, token)
    expect(beforeRetry.items).toHaveLength(1)
    expect(beforeRetry.items[0]).toMatchObject({ id: originalId, status: 'OPEN' })

    // Polling успевает несколько раз обновить списки, но не отправляет заявку повторно.
    await delay(4500)
    expect(submitted).toHaveLength(1)

    await price.fill('24000')
    await quantity.fill('0.002')
    await expect(price).toHaveValue('24000')
    await expect(quantity).toHaveValue('0.002')

    const retry = page.getByRole('button', { name: 'Повторить ту же заявку', exact: true })
    await expect(retry).toBeVisible()
    await retry.click()

    await expect(
        form
            .getByRole('status')
            .filter({ hasText: `№${originalId}` })
            .first(),
    ).toBeVisible({ timeout: 15000 })
    await expect(retry).toHaveCount(0)

    expect(submitted).toHaveLength(2)
    expect(submitted[1]).toEqual(firstBody)
    expect(submitted[1]?.request_key).toBe(firstBody.request_key)
    expect(replays).toHaveLength(1)
    expect(replays[0]?.status).toBe(201)
    expect(replays[0]?.result.id).toBe(originalId)

    const history = await getOrders(request, api, token)
    expect(history.items).toHaveLength(1)
    expect(history.items[0]).toMatchObject({
        id: originalId,
        market_id: market.id,
        side: 'BUY',
        order_type: 'LIMIT',
        status: 'OPEN',
        quantity: '0.001',
        filled_quantity: '0',
        remaining_quantity: '0.001',
        price: '25000',
    })
})
