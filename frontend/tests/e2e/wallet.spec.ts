import { expect, test, type Locator, type Page } from '@playwright/test'
import { expectTerminal, register, submitLogin } from './session.js'

interface CapturedTransfer {
    key: string | undefined
    body: Record<string, unknown>
}

interface TransferResult {
    id: string
    request_key: string
    direction: string
    amount: string
    status: string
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

function captureTransfers(page: Page) {
    const transfers: CapturedTransfer[] = []
    page.on('request', (request) => {
        const isTransfer =
            request.method() === 'POST' && request.url().endsWith('/api/v1/transfers')
        if (!isTransfer) {
            return
        }

        const body: unknown = request.postDataJSON()
        if (typeof body !== 'object' || body === null) {
            throw new Error('Тело перевода должно быть JSON-объектом')
        }

        transfers.push({
            key: request.headers()['idempotency-key'],
            body: body as Record<string, unknown>,
        })
    })
    return transfers
}

async function confirmTransfer(page: Page, button: Locator) {
    const pending = page.waitForResponse(
        (response) =>
            response.request().method() === 'POST' && response.url().endsWith('/api/v1/transfers'),
    )
    await button.click()
    const response = await pending
    expect(response.status()).toBe(201)
    return (await response.json()) as TransferResult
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

test('opens an empty wallet for a new user and lets them pick a deposit asset', async ({
    page,
}) => {
    await page.setViewportSize({ width: 1280, height: 900 })
    const { password } = await register(page)
    await submitLogin(page, password)
    await expectTerminal(page)

    await page.goto('/wallet')
    await expect(page).toHaveURL('/wallet')
    await expect(page.getByRole('heading', { name: 'Кошелёк', exact: true })).toBeVisible()
    await expect(page.getByText('В кошельке пока нет активов')).toBeVisible()
    await expect(page.getByRole('button', { name: 'Вывести', exact: true })).toBeDisabled()

    await page.getByRole('button', { name: 'Пополнить кошелёк' }).click()
    const panel = page.getByRole('region', { name: 'Пополнение' })
    await expect(panel).toBeVisible()
    await expect(panel).toBeFocused()

    const select = panel.getByRole('combobox', { name: 'Актив' })
    await expect(select.locator('option:not([value=""])').first()).toBeAttached()
    await selectAsset(select, 'USDT')
    await expect(select).not.toHaveValue('')
    await expect(panel.getByRole('textbox', { name: 'Сумма' })).toBeVisible()
    await expect(panel.getByRole('button', { name: 'Продолжить', exact: true })).toBeVisible()

    for (const width of [320, 768, 1920]) {
        await page.setViewportSize({ width, height: 800 })
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
            width,
        )
    }
})

test('deposits and withdraws funds through the real API without request_key', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 })
    const { password } = await register(page)
    await submitLogin(page, password)
    await expectTerminal(page)
    const transfers = captureTransfers(page)

    await page.goto('/wallet')
    await expect(page.getByText('В кошельке пока нет активов')).toBeVisible()

    await page.getByRole('button', { name: 'Пополнить кошелёк' }).click()
    const deposit = page.getByRole('region', { name: 'Пополнение' })
    const assetSelect = deposit.getByRole('combobox', { name: 'Актив' })
    await expect(assetSelect.locator('option:not([value=""])').first()).toBeAttached()
    const assetId = await selectAsset(assetSelect, 'USDT')
    await expect(assetSelect).toHaveValue(assetId)

    await deposit.getByRole('textbox', { name: 'Сумма' }).fill('100')
    await deposit.getByRole('button', { name: 'Продолжить', exact: true }).click()
    const confirmDeposit = deposit.getByRole('button', {
        name: 'Подтвердить пополнение',
        exact: true,
    })
    await expect(confirmDeposit).toBeVisible()
    const deposited = await confirmTransfer(page, confirmDeposit)
    await expectUsdtBalances(page, ['100', '0', '100'])

    const history = page.getByRole('region', { name: 'История переводов' })
    await expect(history).toBeVisible()
    const detailButtons = history.getByRole('button', { name: /^Подробности перевода / })
    await expect(detailButtons).toHaveCount(1)
    await expect(
        history.getByRole('button', { name: `Подробности перевода ${deposited.id}` }),
    ).toBeVisible()
    await expect(history.getByText('Выполнено', { exact: true })).toHaveCount(1)

    await page.getByRole('button', { name: 'Вывести USDT', exact: true }).click()
    const withdrawal = page.getByRole('region', { name: 'Вывод' })
    await expect(withdrawal).toBeVisible()
    await expect(
        withdrawal.getByRole('combobox', { name: 'Счёт' }).locator('option:checked'),
    ).toHaveText('USDT')
    await withdrawal.getByRole('textbox', { name: 'Сумма' }).fill('40')
    await withdrawal.getByRole('button', { name: 'Продолжить', exact: true }).click()
    const confirmWithdrawal = withdrawal.getByRole('button', {
        name: 'Подтвердить вывод',
        exact: true,
    })
    await expect(confirmWithdrawal).toBeVisible()
    const withdrawn = await confirmTransfer(page, confirmWithdrawal)
    await expectUsdtBalances(page, ['60', '0', '60'])

    await expect(detailButtons).toHaveCount(2)
    await expect(history.getByText('Выполнено', { exact: true })).toHaveCount(2)
    await expect(history.getByText('Пополнение', { exact: true })).toHaveCount(1)
    await expect(history.getByText('Снятие', { exact: true })).toHaveCount(1)

    const depositDetails = history.getByRole('button', {
        name: `Подробности перевода ${deposited.id}`,
    })
    const withdrawDetails = history.getByRole('button', {
        name: `Подробности перевода ${withdrawn.id}`,
    })
    const [depositBox, withdrawBox] = await Promise.all([
        depositDetails.boundingBox(),
        withdrawDetails.boundingBox(),
    ])
    expect(depositBox).not.toBeNull()
    expect(withdrawBox).not.toBeNull()
    expect(withdrawBox?.y ?? 0).toBeLessThan(depositBox?.y ?? 0)

    const depositKey = deposited.request_key
    expect(transfers[0]?.key).toBe(depositKey)
    await depositDetails.click()
    await expect(history.getByText(depositKey, { exact: true })).toBeVisible()
    await expect(
        history.getByRole('button', { name: 'Скопировать ключ', exact: true }),
    ).toBeVisible()

    await page.reload()
    await expectUsdtBalances(page, ['60', '0', '60'])
    await expect(history).toBeVisible()
    await expect(detailButtons).toHaveCount(2)

    await page.getByRole('button', { name: 'Вывести USDT', exact: true }).click()
    const nextWithdrawal = page.getByRole('region', { name: 'Вывод' })
    const amount = nextWithdrawal.getByRole('textbox', { name: 'Сумма' })
    await expect(amount).toBeVisible()
    await nextWithdrawal.getByRole('button', { name: 'Максимум', exact: true }).click()
    await expect(amount).toHaveValue('60')
    await amount.fill('70')
    await expect(amount).toHaveValue('70')

    const continueButton = nextWithdrawal.getByRole('button', { name: 'Продолжить', exact: true })
    if (await continueButton.isEnabled()) {
        await continueButton.click()
    }
    await expect(
        nextWithdrawal.getByRole('button', { name: 'Подтвердить вывод', exact: true }),
    ).toHaveCount(0)
    await nextWithdrawal.getByRole('button', { name: 'Закрыть', exact: true }).click()
    await expect(nextWithdrawal).toHaveCount(0)

    expect(transfers).toHaveLength(2)
    for (const [index, direction] of ['DEPOSIT', 'WITHDRAW'].entries()) {
        const transfer = transfers[index]
        expect(transfer).toBeDefined()
        if (!transfer) {
            throw new Error('Не хватает запроса перевода')
        }
        expect(transfer.key).toMatch(/^[A-Za-z0-9._:-]{1,64}$/)
        expect(Object.keys(transfer.body).sort()).toEqual(['amount', 'asset_id', 'direction'])
        expect('request_key' in transfer.body).toBe(false)
        expect(transfer.body.asset_id).toBe(assetId)
        expect(transfer.body.direction).toBe(direction)
    }
})

async function openWallet(page: Page, amounts: [string, string, string]) {
    await page.setViewportSize({ width: 1280, height: 900 })
    const { password } = await register(page)
    await submitLogin(page, password)
    await expectTerminal(page)

    const [balance, reserved, available] = amounts
    await page.route('**/api/v1/accounts', (route) =>
        route.fulfill({
            json: [
                { id: '1', asset_id: '1', symbol: 'BTC', balance, reserved, available },
                {
                    id: '2',
                    asset_id: '2',
                    symbol: 'USDT',
                    balance: '1000.50',
                    reserved: '1000.50',
                    available: '0',
                },
            ],
        }),
    )

    await page.goto('/wallet')
    await expect(page.getByRole('table', { name: 'Балансы активов' })).toBeVisible()
}

function balancesTableContainer(page: Page) {
    return page
        .locator('[data-slot="table-container"]')
        .filter({ has: page.getByRole('table', { name: 'Балансы активов' }) })
}

async function expectNoPageOverflow(page: Page, width: number) {
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
        width,
    )
}

async function expectRowActionsInViewport(page: Page) {
    for (const symbol of ['BTC', 'USDT']) {
        for (const action of ['Пополнить', 'Вывести']) {
            const button = page.getByRole('button', { name: `${action} ${symbol}` })
            await expect(button).toBeInViewport({ ratio: 1 })
        }
    }
}

test('fits ordinary balances on desktop without scrolling the table', async ({ page }) => {
    await openWallet(page, ['1250.75', '100.25', '1150.5'])

    const widths = await balancesTableContainer(page).evaluate((node) => ({
        scroll: node.scrollWidth,
        client: node.clientWidth,
    }))
    expect(widths.scroll).toBeLessThanOrEqual(widths.client)
    await expectRowActionsInViewport(page)
    await expectNoPageOverflow(page, 1280)
})

test('keeps row actions visible with maximum balances and wraps cards on mobile', async ({
    page,
}) => {
    // Максимум контракта NUMERIC(40,20): 20 цифр до точки и 20 после.
    const balance = '99999999999999999999.99999999999999999999'
    const reserved = '12345678901234567890.12345678901234567891'
    const available = '87654321098765432109.87654321098765432108'
    await openWallet(page, [balance, reserved, available])

    await expectRowActionsInViewport(page)
    await expectNoPageOverflow(page, 1280)

    const btcRow = page.getByRole('row').filter({ hasText: 'BTC' })
    for (const value of [balance, reserved, available]) {
        await expect(btcRow.getByRole('cell', { name: value })).toHaveCSS('white-space', 'nowrap')
    }

    // В конце прокрутки последняя числовая колонка не должна прятаться под действиями.
    await balancesTableContainer(page).evaluate((node) => {
        node.scrollLeft = node.scrollWidth
    })
    await expectRowActionsInViewport(page)
    const lastAmount = btcRow.getByRole('cell', { name: available })
    await expect(lastAmount).toBeInViewport({ ratio: 1 })
    const amountBox = await lastAmount.boundingBox()
    const actionsBox = await btcRow.getByRole('cell').last().boundingBox()
    expect(amountBox).not.toBeNull()
    expect(actionsBox).not.toBeNull()
    expect((amountBox?.x ?? 0) + (amountBox?.width ?? 0)).toBeLessThanOrEqual(
        (actionsBox?.x ?? 0) + 1,
    )

    await page.setViewportSize({ width: 320, height: 700 })
    await expect(page.getByRole('list', { name: 'Балансы активов' })).toBeVisible()
    await expect(page.getByRole('table', { name: 'Балансы активов' })).toHaveCount(0)
    await expect(page.getByText(balance)).toBeVisible()
    await expect(page.getByText('1000.5').first()).toBeVisible()
    await expect(page.getByText(balance)).toHaveCSS('overflow-wrap', 'anywhere')
    await expectNoPageOverflow(page, 320)

    await page.getByRole('button', { name: 'Пополнить', exact: true }).click()
    await expect(page.getByRole('region', { name: 'Пополнение' })).toBeVisible()
    await expectNoPageOverflow(page, 320)
})
