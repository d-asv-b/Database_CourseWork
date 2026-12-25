import { expect, test, type Page } from '@playwright/test'
import { expectTerminal, register, submitLogin } from './session.js'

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
    await expect(panel.getByText(/появится позже/)).toBeVisible()
    await expect(panel.getByRole('spinbutton')).toHaveCount(0)

    const select = panel.getByRole('combobox', { name: 'Актив' })
    await expect(select.locator('option:not([value=""])').first()).toBeAttached()
    const options = await select.locator('option').evaluateAll((nodes) =>
        nodes.map((node) => ({
            value: (node as HTMLOptionElement).value,
            label: node.textContent ?? '',
        })),
    )
    const option = options.find((candidate) => candidate.value !== '')
    expect(option).toBeDefined()
    expect(option?.value).not.toBe('')
    expect(option?.label).not.toBe('')
    if (!option) {
        throw new Error('Нет активов для пополнения')
    }

    await select.selectOption(option.value)
    await expect(select).toHaveValue(option.value)

    for (const width of [320, 768, 1920]) {
        await page.setViewportSize({ width, height: 800 })
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
            width,
        )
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

    const widths = await page.locator('[data-slot="table-container"]').evaluate((node) => ({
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
    await page.locator('[data-slot="table-container"]').evaluate((node) => {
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
    await expect(page.getByRole('table')).toHaveCount(0)
    await expect(page.getByText(balance)).toBeVisible()
    await expect(page.getByText('1000.5').first()).toBeVisible()
    await expect(page.getByText(balance)).toHaveCSS('overflow-wrap', 'anywhere')
    await expectNoPageOverflow(page, 320)

    await page.getByRole('button', { name: 'Пополнить', exact: true }).click()
    await expect(page.getByRole('region', { name: 'Пополнение' })).toBeVisible()
    await expectNoPageOverflow(page, 320)
})
