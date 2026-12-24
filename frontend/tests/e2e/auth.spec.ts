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
    await expect(page).toHaveURL('/trade')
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

    expect(new Set(secrets).size).toBe(secrets.length)
    await page.getByRole('button', { name: 'Меню пользователя' }).click()
    await page.getByRole('menuitem', { name: 'Выйти' }).click()
    await expect(page).toHaveURL('/login')
    await page.goto('/trade')
    await expect(page).toHaveURL('/login')
    expect(messages.some((line) => secrets.some((secret) => line.includes(secret)))).toBe(false)
})

test('returns to login when the server rejects an expired refresh token', async ({ page }) => {
    const { email, password } = await register(page)
    await submitLogin(page, password)
    await expectTerminal(page)
    expireSession(email, 'refresh')

    const refresh = page.waitForResponse('**/auth/refresh')
    await page.reload()
    expect((await refresh).status()).toBe(401)
    await expect(page).toHaveURL('/login')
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
