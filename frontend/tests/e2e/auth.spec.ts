import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { expect, test, type Page } from '@playwright/test'

async function register(page: Page) {
    const email = `s05-${randomUUID()}@example.org`
    const password = randomUUID()

    await page.goto('/register')
    await page.getByLabel('Имя', { exact: true }).fill('Трейдер')
    await page.getByLabel('Электронная почта').fill(email)
    await page.getByLabel('Пароль', { exact: true }).fill(password)
    await page.getByLabel('Повторите пароль').fill(password)
    await page.getByRole('button', { name: 'Создать аккаунт' }).click()

    await expect(page).toHaveURL('/login')
    await expect(page.getByLabel('Электронная почта')).toHaveValue(email)
    await expect(page.getByLabel('Пароль', { exact: true })).toHaveValue('')

    return { email, password }
}

async function submitLogin(page: Page, password: string) {
    await page.getByLabel('Пароль', { exact: true }).fill(password)
    await page.getByRole('button', { name: 'Войти' }).click()
}

async function expectTerminal(page: Page) {
    await expect(page).toHaveURL((url) => url.pathname === '/trade')
    await expect(page.getByRole('heading', { name: 'Торговый терминал' })).toBeVisible()
}

function expireSession(email: string, token: 'access' | 'refresh') {
    // Сдвигаем начало сессии вместе со сроками, чтобы не нарушить ограничения БД.
    const result = execFileSync(
        'psql',
        ['-XAtq', '-v', 'ON_ERROR_STOP=1', '-v', `email=${email}`, '-v', `token=${token}`],
        {
            encoding: 'utf8',
            input: `
            UPDATE user_sessions AS s
            SET created_at = now() - interval '3 minutes',
                last_used_at = now() - interval '3 minutes',
                access_expires_at = now() - interval '2 minutes',
                expires_at = CASE WHEN :'token' = 'refresh' THEN now() - interval '1 minute'
                                  ELSE s.expires_at END
            FROM users AS u
            WHERE current_database() ~ '^exchange_test_[0-9]+_[0-9]+_[0-9]+$'
              AND s.user_id = u.id AND u.email = :'email'
            RETURNING 1;
        `,
        },
    )

    expect(result.trim()).toBe('1')
}

test('rejects a wrong password and denies a registered trader access to admin', async ({
    page,
}) => {
    const { password } = await register(page)
    await submitLogin(page, randomUUID())
    await expect(page.getByText(/Неверная почта или пароль/)).toBeVisible()

    await submitLogin(page, password)
    await expectTerminal(page)
    await expect(page.locator('a[href="/admin"]')).toHaveCount(0)
    await page.goto('/admin')
    await expect(page).toHaveURL('/403')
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
    await page.reload()
    await expect(page.getByText('0.01 USDT')).toBeVisible()
    const positions = () =>
        page
            .locator('dt')
            .evaluateAll((nodes) => nodes.map((node) => node.getBoundingClientRect().x))
    const before = await positions()
    await page.getByRole('combobox').selectOption('999')
    await expect(page.getByText('Стакан пуст')).toBeVisible()
    await expect(page.getByText('Сделок пока нет')).toBeVisible()
    expect.soft(await positions()).toEqual(before)

    const trades = page.getByRole('region', { name: 'Последние сделки' })
    const order = page.getByRole('heading', { name: 'Новая заявка' }).locator('..')
    const bottom = (element: typeof trades) =>
        element.evaluate((node) => node.getBoundingClientRect().bottom)
    expect(await bottom(trades)).toBe(await bottom(order))
}

test('restores the session on reload and clears it on logout without exposing tokens', async ({
    page,
}) => {
    const messages: string[] = []
    page.on('console', (message) => messages.push(message.text()))
    page.on('pageerror', (error) => messages.push(error.message))

    const { password } = await register(page)
    const secrets: string[] = [password]

    for (const action of ['login', 'refresh']) {
        const response = page.waitForResponse(`**/auth/${action}`)
        if (action === 'login') {
            await submitLogin(page, password)
        } else {
            await page.reload()
        }

        await expectTerminal(page)
        const pair = page.getByRole('combobox', { name: 'Торговая пара' })
        await expect(pair.locator('option:checked')).toHaveText('BTC/USDT')
        await expect(page).toHaveURL(`/trade?market=${await pair.inputValue()}`)
        await expect(page.getByText('0.01 USDT')).toBeVisible()
        const book = page.getByRole('region', { name: 'Стакан заявок' })
        await expect(book.getByText('30000', { exact: true })).toBeVisible()
        await expect(book.getByText('30100', { exact: true })).toBeVisible()
        await expect(page.getByText('Сделок пока нет')).toBeVisible()

        const { access_token } = await (await response).json()
        const cookies = await page.context().cookies()
        const refresh = cookies.find((cookie) => cookie.name === 'refresh_token')
        if (!refresh?.httpOnly) {
            throw new Error('Нет HttpOnly cookie сессии')
        }
        expect(typeof access_token === 'string' && access_token.length > 0).toBe(true)
        secrets.push(access_token, refresh.value)

        const storage = await page.evaluate(() => JSON.stringify([localStorage, sessionStorage]))
        expect(secrets.some((secret) => storage.includes(secret))).toBe(false)
    }

    for (const width of [320, 768, 1920]) {
        await page.setViewportSize({ width, height: 900 })
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
            width,
        )
    }

    await checkMarketLayout(page)

    expect(new Set(secrets).size).toBe(secrets.length)
    await page.getByRole('button', { name: 'Меню пользователя' }).click()
    await page.getByRole('menuitem', { name: 'Выйти' }).click()
    await expect(page.getByText('Гость', { exact: true })).toBeVisible()
    await expectTerminal(page)
    await page.goto('/wallet')
    await expect(page).toHaveURL('/login')
    expect(messages.some((line) => secrets.some((secret) => line.includes(secret)))).toBe(false)
})

test('keeps the public terminal open when the refresh token expires', async ({ page }) => {
    const { email, password } = await register(page)
    await submitLogin(page, password)
    await expectTerminal(page)
    expireSession(email, 'refresh')

    const refresh = page.waitForResponse('**/auth/refresh')
    await page.reload()
    expect((await refresh).status()).toBe(401)
    await expectTerminal(page)
    await expect(page.getByText('Гость', { exact: true })).toBeVisible()
})

test('refreshes an expired access token and retries the protected request once', async ({
    page,
}) => {
    const { email, password } = await register(page)
    await submitLogin(page, password)
    await expectTerminal(page)
    await page.goto('/tests/e2e/session.html')
    const button = page.getByRole('button', { name: 'Получить счета' })
    await expect(button).toBeEnabled()
    expireSession(email, 'access')

    const responses: string[] = []
    page.on('response', (response) => {
        const path = new URL(response.url()).pathname
        if (path.startsWith('/api/v1/')) {
            responses.push(`${path} ${response.status()}`)
        }
    })

    await button.click()
    await expect(page.getByRole('status')).toHaveText('Готово')
    expect(responses).toEqual([
        '/api/v1/accounts 401',
        '/api/v1/auth/refresh 200',
        '/api/v1/auth/me 200',
        '/api/v1/accounts 200',
    ])
})

test('keeps the selected theme and opens settings and wallet from the user menu', async ({
    page,
}) => {
    await page.goto('/login')
    const background = () =>
        page.locator('body').evaluate((body) => getComputedStyle(body).backgroundColor)
    await expect(page.getByRole('button', { name: 'Включить светлую тему' })).toBeVisible()
    const dark = await background()
    await page.getByRole('button', { name: 'Включить светлую тему' }).press('Enter')
    await expect(page.locator('html')).toHaveCSS('color-scheme', 'light')
    expect(await background()).not.toBe(dark)

    const { password } = await register(page)
    await submitLogin(page, password)
    await expectTerminal(page)
    await expect(page.locator('html')).toHaveCSS('color-scheme', 'light')
    await expect(page.getByRole('navigation').getByText('Кошелёк')).toHaveCount(0)

    const menu = page.getByRole('button', { name: 'Меню пользователя' })
    const brand = page.getByRole('link', { name: 'Биржа — главная' })
    for (const width of [1920, 320]) {
        await page.setViewportSize({ width, height: 800 })
        expect(
            await brand.evaluate((link) => link.getBoundingClientRect().left),
        ).toBeLessThanOrEqual(16)
        expect(
            await menu.evaluate((button) => innerWidth - button.getBoundingClientRect().right),
        ).toBeLessThanOrEqual(16)
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width)
    }

    await menu.click()
    await page.getByRole('menuitem', { name: 'Настройки' }).click()
    await expect(page).toHaveURL('/settings')
    const themeSwitch = page.getByRole('switch', { name: 'Тёмная тема' })
    await expect(themeSwitch).not.toBeChecked()
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await themeSwitch.evaluate((element) => {
        element.style.zoom = '0.8'
    })

    for (const checked of [false, true]) {
        if (checked) {
            await themeSwitch.press('Space')
        }

        const track = await themeSwitch.boundingBox()
        const thumb = await themeSwitch.locator('circle').boundingBox()
        if (!track || !thumb) {
            throw new Error('Переключатель темы не виден')
        }

        const top = thumb.y - track.y
        const bottom = track.height - thumb.height - top
        const left = thumb.x - track.x
        const right = track.width - thumb.width - left
        expect(top).toBeGreaterThanOrEqual(2)
        expect(bottom).toBeCloseTo(top, 1)
        expect(checked ? right : left).toBeCloseTo(top, 1)
    }

    await expect(page.getByRole('button', { name: 'Включить светлую тему' })).toBeVisible()
    await page.reload()
    await expect(themeSwitch).toBeChecked()

    const name = page.getByLabel('Имя', { exact: true })
    await expect(name).toHaveValue('Трейдер')
    await expect(name).toBeDisabled()
    for (const label of ['Текущий пароль', 'Новый пароль', 'Повторите новый пароль']) {
        const field = page.getByLabel(label, { exact: true })
        await expect(field).toHaveAttribute('type', 'password')
        await expect(field).toBeDisabled()
    }

    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320)
    expect(await background()).toBe(dark)

    await menu.click()
    await page.getByRole('menuitem', { name: 'Кошелёк' }).click()
    await expect(page).toHaveURL('/wallet')
})
