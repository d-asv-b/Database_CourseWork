import { setTimeout as delay } from 'node:timers/promises'
import { expect, test, type APIRequestContext, type Locator, type Page } from '@playwright/test'
import { expectTerminal, register, submitLogin } from './session.js'

interface CapturedAttempt {
    key: string | undefined
    body: Record<string, unknown>
}

interface TransferResult {
    id: string
    account_id: string
    asset_id: string
    direction: string
    amount: string
    request_key: string
    status: string
}

interface AccountRow {
    id: string
    asset_id: string
    symbol: string
    balance: string
    reserved: string
    available: string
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

async function selectAsset(select: Locator, symbol: string) {
    const options = await select.locator('option').evaluateAll((nodes) =>
        nodes.map((node) => ({
            value: (node as HTMLOptionElement).value,
            label: node.textContent ?? '',
        })),
    )
    const option = options.find(
        (candidate) => candidate.value !== '' && candidate.label.trim().split(/\s+/)[0] === symbol,
    )
    expect(option).toBeDefined()
    if (!option) {
        throw new Error(`Нет актива ${symbol}`)
    }
    await select.selectOption(option.value)
    return option.value
}

function usdtRow(page: Page) {
    return page.getByRole('row').filter({
        has: page.getByRole('button', { name: 'Вывести USDT', exact: true }),
    })
}

async function expectUsdtBalances(page: Page, values: [string, string, string]) {
    const row = usdtRow(page)
    await expect(row).toBeVisible({ timeout: 15_000 })
    for (const [index, value] of values.entries()) {
        await expect(row.getByRole('cell').nth(index + 1)).toHaveText(value)
    }
}

function isTransferPost(response: { request(): { method(): string }; url(): string }) {
    return (
        response.request().method() === 'POST' &&
        new URL(response.url()).pathname === '/api/v1/transfers'
    )
}

async function expectUnknownAttemptLocked(page: Page, panel: Locator, retry: Locator) {
    await expect(retry).toBeVisible({ timeout: 15_000 })
    await expect(retry).toBeEnabled()
    await expect(panel.getByRole('group', { name: 'Подтверждение операции' })).toBeVisible()
    await expect(panel.getByRole('button', { name: 'Закрыть', exact: true })).toBeDisabled()
    await expect(page.getByRole('button', { name: 'Пополнить', exact: true })).toBeDisabled()
    await expect(page.getByRole('button', { name: 'Вывести', exact: true })).toBeDisabled()
    await expect(panel.getByRole('button', { name: 'Продолжить', exact: true })).toHaveCount(0)
    await expect(
        panel.getByRole('button', { name: 'Подтвердить пополнение', exact: true }),
    ).toHaveCount(0)
}

async function getAccounts(request: APIRequestContext, api: URL, token: string) {
    const response = await request.get(endpoint(api, 'accounts'), {
        headers: authHeaders(token),
    })
    expect(response.status()).toBe(200)
    return (await response.json()) as AccountRow[]
}

async function getTransfers(request: APIRequestContext, api: URL, token: string) {
    const response = await request.get(endpoint(api, 'transfers'), {
        headers: authHeaders(token),
    })
    expect(response.status()).toBe(200)
    return (await response.json()) as { items: TransferResult[] }
}

test('keeps the same deposit attempt after COMMIT_UNKNOWN and 429, then replays it once', async ({
    page,
    request,
}) => {
    test.setTimeout(90_000)
    await page.setViewportSize({ width: 1280, height: 900 })

    const { password } = await register(page)
    const loginResponse = await login(page, password)
    const api = new URL('../', loginResponse.url())
    await expectTerminal(page)

    // Полная загрузка страницы восстанавливает сессию через refresh и ротирует токены.
    const refreshPending = page.waitForResponse(
        (response) =>
            response.request().method() === 'POST' && response.url().endsWith('/auth/refresh'),
    )
    await page.goto('/wallet')
    const refreshResponse = await refreshPending
    expect(refreshResponse.status()).toBe(200)
    const { access_token: token } = (await refreshResponse.json()) as { access_token: string }

    await expect(page.getByRole('heading', { name: 'Кошелёк', exact: true })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Пополнить', exact: true })).toBeEnabled()
    await page.getByRole('button', { name: 'Пополнить', exact: true }).click()

    const panel = page.getByRole('region', { name: 'Пополнение' })
    await expect(panel).toBeVisible()
    const select = panel.getByRole('combobox', { name: 'Актив' })
    await expect(select.locator('option:not([value=""])').first()).toBeAttached()
    const assetId = await selectAsset(select, 'USDT')
    await expect(select).toHaveValue(assetId)
    await panel.getByRole('textbox', { name: 'Сумма' }).fill('100')
    await panel.getByRole('button', { name: 'Продолжить', exact: true }).click()
    const confirm = panel.getByRole('button', { name: 'Подтвердить пополнение', exact: true })
    await expect(confirm).toBeVisible()

    const attempts: CapturedAttempt[] = []
    const replays: { status: number; result: TransferResult }[] = []
    let committed: TransferResult | null = null

    // Барьер удерживает 429 в обработчике, пока тест проверяет состояние ожидания.
    let rateLimitReached!: () => void
    let releaseRateLimit!: () => void
    const rateLimitAttempt = new Promise<void>((resolve) => {
        rateLimitReached = resolve
    })
    const rateLimitGate = new Promise<void>((resolve) => {
        releaseRateLimit = resolve
    })

    await page.route('**/api/v1/transfers*', async (route) => {
        const req = route.request()
        const url = new URL(req.url())
        if (req.method() !== 'POST' || url.pathname !== '/api/v1/transfers') {
            await route.continue()
            return
        }

        const body: unknown = req.postDataJSON()
        if (typeof body !== 'object' || body === null) {
            throw new Error('Тело перевода должно быть JSON-объектом')
        }
        attempts.push({
            key: req.headers()['idempotency-key'],
            body: body as Record<string, unknown>,
        })

        // Первый запрос реально проводится backend: коммит уже произошёл.
        if (attempts.length === 1) {
            const response = await route.fetch()
            expect(response.status()).toBe(201)
            committed = (await response.json()) as TransferResult
            expect(committed.status).toBe('COMPLETED')
            await route.fulfill({
                status: 500,
                json: {
                    code: 'COMMIT_UNKNOWN',
                    message: 'Исход транзакции неизвестен.',
                    correlation_id: 'e2e-commit-unknown',
                },
            })
            return
        }

        // Второй запрос отклонён лимитером до обработки: исход первой попытки всё ещё неизвестен.
        if (attempts.length === 2) {
            rateLimitReached()
            await rateLimitGate
            await route.fulfill({
                status: 429,
                json: {
                    code: 'RATE_LIMITED',
                    message: 'Слишком много запросов.',
                    correlation_id: 'e2e-rate-limited',
                },
            })
            return
        }

        // Третий запрос проходит реально и возвращает сохранённый результат того же ключа.
        const response = await route.fetch()
        const result = (await response.json()) as TransferResult
        replays.push({ status: response.status(), result })
        await route.fulfill({ response, json: result })
    })

    const unknownResult = 'Результат перевода неизвестен. Повторите операцию с тем же ключом.'
    const retry = panel.getByRole('button', { name: 'Повторить ту же операцию', exact: true })

    await confirm.click()

    await expect(panel.getByRole('alert')).toHaveText(unknownResult, { timeout: 15_000 })
    await expectUnknownAttemptLocked(page, panel, retry)

    expect(attempts).toHaveLength(1)
    const first = attempts[0]!
    const firstBody = first.body
    expect(first.key).toMatch(/^[A-Za-z0-9._:-]{1,64}$/)
    expect(firstBody).toEqual({ asset_id: assetId, direction: 'DEPOSIT', amount: '100' })
    expect(committed).not.toBeNull()

    const limitedResponsePending = page.waitForResponse(isTransferPost)
    await retry.click()
    await rateLimitAttempt
    // Обработчик удерживает ответ, поэтому состояние отправки гарантированно видно.
    await expect(panel.getByRole('button', { name: 'Отправка…', exact: true })).toBeVisible()
    await expect(retry).toHaveCount(0)
    releaseRateLimit()
    const limitedResponse = await limitedResponsePending
    expect(limitedResponse.status()).toBe(429)

    // 429 не меняет попытку: тот же ключ и тело, повтор остаётся доступен.
    await expect(panel.getByRole('alert')).toHaveText(unknownResult, { timeout: 15_000 })
    await expectUnknownAttemptLocked(page, panel, retry)
    expect(attempts).toHaveLength(2)
    expect(attempts[1]?.key).toBe(first.key)
    expect(attempts[1]?.body).toEqual(firstBody)

    const replayResponsePending = page.waitForResponse(isTransferPost)
    await retry.click()
    const replayResponse = await replayResponsePending
    expect(replayResponse.status()).toBe(201)

    await expect(panel.getByText('Пополнение выполнено', { exact: true })).toBeVisible({
        timeout: 15_000,
    })
    await expect(retry).toHaveCount(0)
    await expect(panel.getByRole('alert')).toHaveCount(0)

    expect(attempts).toHaveLength(3)
    for (const attempt of attempts) {
        expect(attempt.key).toBe(first.key)
        expect(attempt.body).toEqual(firstBody)
    }
    expect(replays).toHaveLength(1)
    expect(replays[0]?.status).toBe(201)
    expect(replays[0]?.result.id).toBe(committed!.id)
    expect(replays[0]?.result.request_key).toBe(first.key)
    expect(replays[0]?.result).toEqual(committed)

    // Единственное зачисление: баланс вырос ровно на 100 USDT.
    await expectUsdtBalances(page, ['100', '0', '100'])

    const accounts = await getAccounts(request, api, token)
    const usdt = accounts.find((account) => account.symbol === 'USDT')
    expect(usdt).toBeDefined()
    expect(Number(usdt?.balance)).toBe(100)
    expect(Number(usdt?.reserved)).toBe(0)
    expect(Number(usdt?.available)).toBe(100)

    const history = await getTransfers(request, api, token)
    expect(history.items).toHaveLength(1)
    expect(history.items[0]).toMatchObject({
        id: committed!.id,
        account_id: committed!.account_id,
        asset_id: assetId,
        direction: 'DEPOSIT',
        amount: committed!.amount,
        request_key: first.key,
        status: 'COMPLETED',
    })
})
