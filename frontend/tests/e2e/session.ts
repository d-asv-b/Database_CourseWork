import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { expect, test, type Page } from '@playwright/test'

export async function register(page: Page) {
    const email = `s05-${randomUUID()}@example.org`
    const password = randomUUID()

    await page.goto('/register')
    await page.getByLabel('Имя', { exact: true }).fill('Трейдер')
    await page.getByLabel('Электронная почта').fill(email)
    await page.getByLabel('Пароль', { exact: true }).fill(password)
    await page.getByLabel('Повторите пароль').fill(password)
    const submit = page.getByRole('button', { name: 'Создать аккаунт' })
    const registration = page.waitForResponse(
        (response) =>
            response.request().method() === 'POST' && response.url().endsWith('/auth/register'),
    )
    await submit.click()
    const response = await registration

    // У всех браузерных контекстов один IP. Повторяем только явно отклонённую регистрацию.
    if (response.status() === 429) {
        const seconds = Number(await response.headerValue('retry-after'))
        if (!Number.isInteger(seconds) || seconds < 1 || seconds > 60) {
            throw new Error('Некорректный Retry-After при регистрации')
        }

        test.setTimeout(test.info().timeout + seconds * 1000)
        await delay(seconds * 1000)
        await submit.click()
    }

    await expect(page).toHaveURL('/login')
    await expect(page.getByLabel('Электронная почта')).toHaveValue(email)
    await expect(page.getByLabel('Пароль', { exact: true })).toHaveValue('')

    return { email, password }
}

export async function submitLogin(page: Page, password: string) {
    await page.getByLabel('Пароль', { exact: true }).fill(password)
    await page.getByRole('button', { name: 'Войти' }).click()
}

export async function expectTerminal(page: Page) {
    await expect(page).toHaveURL((url) => url.pathname === '/trade')
    await expect(page.getByRole('heading', { name: 'Торговый терминал' })).toBeVisible()
}
