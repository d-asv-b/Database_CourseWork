import { expect, test, type Page } from '@playwright/test'
import { expectTerminal, register, submitLogin } from './session.js'

interface HistoryItem {
    id: string
    account_id: string
    asset_id: string
    amount: string
    direction: 'DEPOSIT' | 'WITHDRAW'
    request_key: string
    status: 'COMPLETED' | 'REJECTED'
    created_at: string
    completed_at: string | null
}

const completedWithdrawal: HistoryItem = {
    id: '105',
    account_id: '1',
    asset_id: '1',
    amount: '40.5',
    direction: 'WITHDRAW',
    request_key: '5b1f6c8e-2a7d-4c3b-9e1f-8a6d5c4b3a20',
    status: 'COMPLETED',
    created_at: '2026-12-20T12:05:00Z',
    completed_at: '2026-12-20T12:05:01Z',
}

const rejectedDeposit: HistoryItem = {
    id: '104',
    account_id: '1',
    asset_id: '1',
    amount: '100',
    direction: 'DEPOSIT',
    request_key: '9c8d7e6f-1a2b-4c3d-8e9f-0a1b2c3d4e5f',
    status: 'REJECTED',
    created_at: '2026-12-20T11:00:00Z',
    completed_at: null,
}

const completedDeposit: HistoryItem = {
    id: '103',
    account_id: '1',
    asset_id: '1',
    amount: '250',
    direction: 'DEPOSIT',
    request_key: '3f2e1d0c-9b8a-4f7e-8d6c-5b4a3f2e1d0c',
    status: 'COMPLETED',
    created_at: '2026-12-20T10:00:00Z',
    completed_at: '2026-12-20T10:00:01Z',
}

const olderWithdrawal: HistoryItem = {
    id: '102',
    account_id: '1',
    asset_id: '1',
    amount: '10',
    direction: 'WITHDRAW',
    request_key: '7a6b5c4d-3e2f-4a1b-9c8d-7e6f5a4b3c2d',
    status: 'COMPLETED',
    created_at: '2026-12-19T09:00:00Z',
    completed_at: '2026-12-19T09:00:01Z',
}

const firstPage = [completedWithdrawal, rejectedDeposit]
const secondPage = [completedDeposit, olderWithdrawal]
const allItems = [...firstPage, ...secondPage]

async function expectHistoryItems(page: Page, items: HistoryItem[]) {
    const history = page.getByRole('region', { name: 'История переводов' })
    const details = history.getByRole('button', { name: /^Подробности перевода / })
    await expect(details).toHaveCount(items.length)

    for (const item of items) {
        await expect(
            history.getByRole('button', { name: `Подробности перевода ${item.id}` }),
        ).toHaveCount(1)
    }

    const labels = await details.evaluateAll((nodes) =>
        nodes.map((node) => node.getAttribute('aria-label')),
    )
    expect(new Set(labels).size).toBe(items.length)
    return history
}

function isHistoryGet(response: { request(): { method(): string; url(): string } }) {
    const request = response.request()
    if (request.method() !== 'GET') {
        return false
    }

    const url = new URL(request.url())
    return url.pathname === '/api/v1/transfers'
}

test('loads history pages with a real cursor, shows rejected rows and fits viewports', async ({
    page,
}) => {
    await page.setViewportSize({ width: 1280, height: 900 })
    const { password } = await register(page)
    await submitLogin(page, password)
    await expectTerminal(page)

    const requests: (string | null)[] = []
    await page.route('**/api/v1/accounts', (route) =>
        route.fulfill({
            json: [
                {
                    id: '1',
                    asset_id: '1',
                    symbol: 'USDT',
                    balance: '100',
                    reserved: '0',
                    available: '100',
                },
            ],
        }),
    )
    await page.route('**/api/v1/transfers*', async (route) => {
        const request = route.request()
        const url = new URL(request.url())
        const isList = request.method() === 'GET' && url.pathname === '/api/v1/transfers'
        if (!isList) {
            await route.continue()
            return
        }

        const before = url.searchParams.get('before')
        requests.push(before)
        if (before === null) {
            await route.fulfill({
                json: { items: firstPage, next_before: rejectedDeposit.id },
            })
            return
        }

        if (before === rejectedDeposit.id) {
            await route.fulfill({ json: { items: secondPage, next_before: null } })
            return
        }

        await route.fulfill({
            status: 400,
            json: { code: 'BAD_REQUEST', message: 'Неизвестный курсор' },
        })
    })

    await page.goto('/wallet')
    const history = await expectHistoryItems(page, firstPage)
    await expect(history.getByText('Выполнено', { exact: true })).toHaveCount(1)
    await expect(history.getByText('Отклонено', { exact: true })).toHaveCount(1)
    await expect(history.getByText('Пополнение', { exact: true })).toHaveCount(1)
    await expect(history.getByText('Снятие', { exact: true })).toHaveCount(1)
    expect(requests.length).toBeGreaterThanOrEqual(1)
    expect(requests.every((before) => before === null)).toBe(true)

    const rejectedDetails = history.getByRole('button', {
        name: `Подробности перевода ${rejectedDeposit.id}`,
    })
    await rejectedDetails.click()
    await expect(history.getByText(rejectedDeposit.request_key, { exact: true })).toBeVisible()
    await expect(
        history.getByRole('button', { name: 'Скопировать ключ', exact: true }),
    ).toBeVisible()
    await rejectedDetails.click()
    await expect(
        history.getByRole('button', { name: 'Скопировать ключ', exact: true }),
    ).toHaveCount(0)

    const requestsBeforeRefresh = requests.length
    const refreshResponse = page.waitForResponse(
        (response) => isHistoryGet(response) && !new URL(response.url()).searchParams.has('before'),
    )
    await history.getByRole('button', { name: 'Обновить', exact: true }).click()
    await refreshResponse
    expect(requests.length).toBeGreaterThan(requestsBeforeRefresh)
    expect(requests.at(-1)).toBeNull()
    await expectHistoryItems(page, firstPage)

    const requestsBeforeMore = requests.length
    const nextPageResponse = page.waitForResponse(
        (response) =>
            isHistoryGet(response) &&
            new URL(response.url()).searchParams.get('before') === rejectedDeposit.id,
    )
    await history.getByRole('button', { name: 'Загрузить ещё', exact: true }).click()
    await nextPageResponse
    expect(requests.length).toBeGreaterThan(requestsBeforeMore)
    expect(requests.at(-1)).toBe(rejectedDeposit.id)

    await expectHistoryItems(page, allItems)
    await expect(history.getByText('Выполнено', { exact: true })).toHaveCount(3)
    await expect(history.getByText('Отклонено', { exact: true })).toHaveCount(1)
    await expect(history.getByText('Пополнение', { exact: true })).toHaveCount(2)
    await expect(history.getByText('Снятие', { exact: true })).toHaveCount(2)

    for (const width of [320, 768, 1920]) {
        await page.setViewportSize({ width, height: 800 })
        await expectHistoryItems(page, allItems)
        if (width === 320) {
            await history
                .getByRole('button', {
                    name: `Подробности перевода ${olderWithdrawal.id}`,
                })
                .click()
            await expect(
                history.getByText(olderWithdrawal.request_key, { exact: true }),
            ).toBeVisible()
        }
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
            width,
        )
    }
})

test('keeps the maximum transfer amount inside the card on a 320px viewport', async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 800 })
    const { password } = await register(page)
    await submitLogin(page, password)
    await expectTerminal(page)

    const maxAmount = '99999999999999999999.99999999999999999999'
    const transfer: HistoryItem = {
        ...completedDeposit,
        id: '201',
        amount: maxAmount,
    }

    await page.route('**/api/v1/accounts', (route) =>
        route.fulfill({
            json: [
                {
                    id: '1',
                    asset_id: '1',
                    symbol: 'USDT',
                    balance: '100',
                    reserved: '0',
                    available: '100',
                },
            ],
        }),
    )
    await page.route('**/api/v1/transfers*', async (route) => {
        const request = route.request()
        const url = new URL(request.url())
        if (request.method() !== 'GET' || url.pathname !== '/api/v1/transfers') {
            await route.continue()
            return
        }

        await route.fulfill({ json: { items: [transfer], next_before: null } })
    })

    await page.goto('/wallet')
    const history = page.getByRole('region', { name: 'История переводов' })
    const list = history.getByRole('list', { name: 'История переводов' })
    const card = list.locator('li')
    const amount = card.getByText(`+${maxAmount}`, { exact: true })
    await expect(amount).toBeVisible()

    async function expectTextInsideContainer(text: string, container: typeof card) {
        const result = await container.evaluate((node, expected) => {
            const element = Array.from(node.querySelectorAll('*')).find(
                (candidate) =>
                    candidate.children.length === 0 && candidate.textContent === expected,
            )
            if (!element) {
                return null
            }
            const box = node.getBoundingClientRect()
            const style = getComputedStyle(node)
            const right =
                box.right - parseFloat(style.borderRightWidth) - parseFloat(style.paddingRight)
            const left =
                box.left + parseFloat(style.borderLeftWidth) + parseFloat(style.paddingLeft)
            const rects = Array.from(element.getClientRects())
            return {
                ok:
                    rects.length > 0 &&
                    rects.every((rect) => rect.left >= left - 0.5 && rect.right <= right + 0.5),
                rects: rects.map((rect) => ({
                    left: rect.left,
                    right: rect.right,
                })),
                left,
                right,
                text: element.textContent,
            }
        }, text)
        expect(result).not.toBeNull()
        expect(result?.ok).toBe(true)
    }

    await expectTextInsideContainer(`+${maxAmount}`, card)
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320)

    await card.getByRole('button', { name: `Подробности перевода ${transfer.id}` }).click()
    const details = card.getByRole('region', { name: `Детали перевода ${transfer.id}` })
    await expect(details).toBeVisible()
    await expectTextInsideContainer(maxAmount, details)
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320)
})
