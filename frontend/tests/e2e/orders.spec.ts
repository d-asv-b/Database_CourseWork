import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { expect, test, type APIRequestContext, type APIResponse } from '@playwright/test'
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

interface Order {
    id: string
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

interface Account {
    asset_id: string
    symbol: string
    balance: string
    reserved: string
    available: string
}

const authHeaders = (token: string) => ({ Authorization: `Bearer ${token}` })

function endpoint(api: URL, path: string, query: Record<string, string> = {}) {
    const url = new URL(path, api)
    for (const [key, value] of Object.entries(query)) {
        url.searchParams.set(key, value)
    }
    return url.href
}

async function waitRetry(response: APIResponse) {
    const seconds = Number(response.headers()['retry-after'])
    if (!Number.isInteger(seconds) || seconds < 1 || seconds > 60) {
        throw new Error('Некорректный Retry-After')
    }

    test.setTimeout(test.info().timeout + seconds * 1000)
    await delay(seconds * 1000)
}

async function createSeller(request: APIRequestContext, api: URL, origin: string) {
    const email = `s06-seller-${randomUUID()}@example.org`
    const password = randomUUID()
    const registrationBody = { email, name: 'Продавец', password }
    let registration = await request.post(endpoint(api, 'auth/register'), {
        data: registrationBody,
    })
    if (registration.status() === 429) {
        await waitRetry(registration)
        registration = await request.post(endpoint(api, 'auth/register'), {
            data: registrationBody,
        })
    }
    expect(registration.status()).toBe(201)

    const loginHeaders = { 'X-CSRF-Protection': '1', Origin: origin }
    let login = await request.post(endpoint(api, 'auth/login'), {
        headers: loginHeaders,
        data: { email, password },
    })
    if (login.status() === 429) {
        await waitRetry(login)
        login = await request.post(endpoint(api, 'auth/login'), {
            headers: loginHeaders,
            data: { email, password },
        })
    }
    expect(login.status()).toBe(200)
    const { access_token } = (await login.json()) as { access_token: string }
    return access_token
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
    const transfer = (await response.json()) as { status: string }
    expect(transfer.status).toBe('COMPLETED')
}

async function placeOrder(
    request: APIRequestContext,
    api: URL,
    token: string,
    body: Record<string, string>,
) {
    const response = await request.post(endpoint(api, 'orders'), {
        headers: authHeaders(token),
        data: { ...body, request_key: randomUUID() },
    })
    expect(response.status()).toBe(201)
    return (await response.json()) as Order
}

async function getOrders(
    request: APIRequestContext,
    api: URL,
    token: string,
    query: Record<string, string> = {},
) {
    const response = await request.get(endpoint(api, 'orders', query), {
        headers: authHeaders(token),
    })
    expect(response.status()).toBe(200)
    return (await response.json()) as OrderPage
}

async function getAccount(request: APIRequestContext, api: URL, token: string, assetId: string) {
    const response = await request.get(endpoint(api, 'accounts'), {
        headers: authHeaders(token),
    })
    expect(response.status()).toBe(200)
    const accounts = (await response.json()) as Account[]
    const account = accounts.find((item) => item.asset_id === assetId)
    if (!account) {
        throw new Error(`Нет счёта для актива ${assetId}`)
    }
    return account
}

test('shows a partially filled order, cancels it in the open tab and releases its reserve', async ({
    page,
    request,
}) => {
    const { password } = await register(page)
    const loginResponse = page.waitForResponse('**/auth/login')
    await submitLogin(page, password)
    const login = await loginResponse
    expect(login.status()).toBe(200)
    const { access_token: token } = (await login.json()) as { access_token: string }
    const api = new URL('../', login.url())
    await expectTerminal(page)

    const orders = page.getByRole('heading', { name: 'Мои ордера' }).locator('../..')
    const openTab = orders.getByRole('tab', { name: 'Открытые ордера' })
    const historyTab = orders.getByRole('tab', { name: 'История' })
    await expect(openTab).toBeVisible()
    await expect(historyTab).toBeVisible()
    await expect(openTab).toHaveAttribute('aria-selected', 'true')
    const visible = (text: RegExp) => orders.getByText(text).filter({ visible: true })
    const visibleStatus = (text: string) =>
        orders.getByText(text, { exact: true }).filter({ visible: true })
    const form = page.getByRole('region', { name: 'Новая заявка' })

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
    const seller = await createSeller(request, api, new URL(page.url()).origin)
    await deposit(request, api, seller, btc.id, '0.1')

    const buyerOrder = await placeOrder(request, api, token, {
        market_id: market.id,
        side: 'BUY',
        order_type: 'LIMIT',
        quantity: '0.01',
        price: '29500',
    })
    expect(buyerOrder).toMatchObject({
        status: 'OPEN',
        quantity: '0.01',
        filled_quantity: '0',
        remaining_quantity: '0.01',
    })

    const initialOpen = await getOrders(request, api, token, { open_only: 'true' })
    expect(initialOpen.items.find((order) => order.id === buyerOrder.id)).toMatchObject({
        status: 'OPEN',
        remaining_quantity: '0.01',
    })
    const initialHistory = await getOrders(request, api, token)
    expect(initialHistory.items.some((order) => order.id === buyerOrder.id)).toBe(true)

    await expect(visibleStatus('Открыт').first()).toBeVisible({ timeout: 15000 })
    await expect(visible(/29500/).first()).toBeVisible({ timeout: 15000 })
    await expect(visible(/0\.01/).first()).toBeVisible({ timeout: 15000 })

    const sellerOrder = await placeOrder(request, api, seller, {
        market_id: market.id,
        side: 'SELL',
        order_type: 'MARKET',
        quantity: '0.004',
    })
    expect(sellerOrder.status).toBe('FILLED')

    const partial = await getOrders(request, api, token, { open_only: 'true' })
    expect(partial.items.find((order) => order.id === buyerOrder.id)).toMatchObject({
        status: 'PARTIALLY_FILLED',
        quantity: '0.01',
        filled_quantity: '0.004',
        remaining_quantity: '0.006',
        price: '29500',
    })

    const balanceBeforeCancel = await getAccount(request, api, token, usdt.id)
    expect(balanceBeforeCancel).toMatchObject({
        balance: '882',
        reserved: '177',
        available: '705',
    })

    await expect(visibleStatus('Частично исполнен').first()).toBeVisible({ timeout: 15000 })
    await expect(visibleStatus('Открыт')).toHaveCount(0, { timeout: 15000 })
    await expect(visible(/0\.006/).first()).toBeVisible({ timeout: 15000 })
    await expect(visible(/29500/).first()).toBeVisible()
    await expect(openTab).toHaveAttribute('aria-selected', 'true')
    await expect(form.getByText('705 USDT', { exact: true })).toBeVisible({ timeout: 15000 })

    const cancelButton = orders.getByRole('button', { name: 'Отменить' }).filter({ visible: true })
    await expect(cancelButton).toHaveCount(1)
    const canceled = page.waitForResponse(
        (response) =>
            response.request().method() === 'DELETE' &&
            new URL(response.url()).pathname.endsWith(`/orders/${buyerOrder.id}`),
    )
    await cancelButton.click()
    const cancelResponse = await canceled
    expect(cancelResponse.status()).toBe(200)
    expect(((await cancelResponse.json()) as Order).status).toBe('CANCELED')

    await expect(cancelButton).toHaveCount(0, { timeout: 15000 })
    await expect(visible(/29500/)).toHaveCount(0, { timeout: 15000 })
    await historyTab.click()
    await expect(visible(/Отменён/).first()).toBeVisible({ timeout: 15000 })
    await expect(form.getByText('882 USDT', { exact: true })).toBeVisible({ timeout: 15000 })

    const openAfterCancel = await getOrders(request, api, token, { open_only: 'true' })
    expect(openAfterCancel.items.some((order) => order.id === buyerOrder.id)).toBe(false)

    const history = await getOrders(request, api, token)
    expect(history.next_before).toBeNull()
    const canceledOrder = history.items.find((order) => order.id === buyerOrder.id)
    expect(canceledOrder).toMatchObject({
        status: 'CANCELED',
        quantity: '0.01',
        filled_quantity: '0.004',
        remaining_quantity: '0.006',
        price: '29500',
    })

    const explicitHistory = await getOrders(request, api, token, { open_only: 'false' })
    expect(explicitHistory.items.some((order) => order.id === buyerOrder.id)).toBe(true)

    const olderOpen = await getOrders(request, api, token, {
        open_only: 'true',
        before: buyerOrder.id,
    })
    expect(olderOpen).toMatchObject({ items: [], next_before: null })
    const olderHistory = await getOrders(request, api, token, { before: buyerOrder.id })
    expect(olderHistory).toMatchObject({ items: [], next_before: null })

    const balanceAfterCancel = await getAccount(request, api, token, usdt.id)
    expect(balanceAfterCancel).toMatchObject({
        balance: '882',
        reserved: '0',
        available: '882',
    })
})
