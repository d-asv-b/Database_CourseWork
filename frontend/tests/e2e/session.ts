import { randomUUID } from 'node:crypto'
import { expect, type Page } from '@playwright/test'

export async function register(page: Page) {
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

export async function submitLogin(page: Page, password: string) {
    await page.getByLabel('Пароль', { exact: true }).fill(password)
    await page.getByRole('button', { name: 'Войти' }).click()
}

export async function expectTerminal(page: Page) {
    await expect(page).toHaveURL((url) => url.pathname === '/trade')
    await expect(page.getByRole('heading', { name: 'Торговый терминал' })).toBeVisible()
}
