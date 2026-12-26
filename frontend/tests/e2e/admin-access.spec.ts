import { expect, test, type Page } from '@playwright/test'

interface Profile {
    roles: string[]
    permissions: number
}

const sections = [
    { href: '/admin/assets', label: 'Активы' },
    { href: '/admin/markets', label: 'Рынки' },
    { href: '/admin/simulation', label: 'Симуляция' },
    { href: '/admin/analytics', label: 'Аналитика' },
] as const

type Section = (typeof sections)[number]

const [assets, markets, simulation, analytics] = sections

const removedSections = ['/admin/accounts'] as const

async function openProfile(page: Page, profile: Profile, path = '/admin') {
    const user = {
        id: '1',
        email: 'admin@example.org',
        name: 'Тест',
        roles: profile.roles,
        permissions: profile.permissions,
    }

    await page.route('**/api/v1/**', (route) => {
        const { pathname } = new URL(route.request().url())
        if (pathname === '/api/v1/auth/refresh') {
            return route.fulfill({
                json: { access_token: 'fixture', expires_in: 60, token_type: 'Bearer' },
            })
        }
        if (pathname === '/api/v1/auth/me') {
            return route.fulfill({ json: user })
        }
        if (pathname === '/api/v1/accounts') {
            return route.fulfill({ json: [] })
        }
        if (pathname === '/api/v1/assets') {
            return route.fulfill({ json: { items: [], next_after: null } })
        }
        if (pathname === '/api/v1/markets') {
            return route.fulfill({ json: { items: [], next_after: null } })
        }
        if (pathname === '/api/v1/simulation/state') {
            return route.fulfill({ json: { state: 'STOPPED' } })
        }

        return route.fulfill({ json: { items: [], next_after: null, next_before: null } })
    })

    await page.goto(path)
}

function adminNav(page: Page) {
    return page.getByRole('navigation', { name: 'Разделы управления' })
}

async function expectSection(page: Page, section: Section) {
    await expect(page).toHaveURL(section.href)
    await expect(
        page.getByRole('heading', { level: 2, name: section.label, exact: true }),
    ).toBeVisible()
}

async function expectLinks(page: Page, expected: readonly Section[]) {
    const links = adminNav(page).getByRole('link')
    await expect(links).toHaveCount(expected.length)
    for (const [index, section] of expected.entries()) {
        await expect(links.nth(index)).toHaveAttribute('href', section.href)
        await expect(links.nth(index)).toHaveText(section.label)
    }
}

async function expectForbidden(page: Page, path: string) {
    await page.goto(path)
    await expect(page).toHaveURL('/403')
    await expect(page.getByRole('heading', { name: /403/ })).toBeVisible()
}

test('redirects /admin to the first available section and keeps partial rights', async ({
    page,
}) => {
    await openProfile(page, { roles: ['TRADER'], permissions: 1 | 4 | 8 })

    await expectSection(page, markets)
    await expectLinks(page, [markets, simulation])
    await expect(page.getByRole('link', { name: 'Управление', exact: true })).toBeVisible()

    await expectForbidden(page, '/admin/assets')

    await page.goto('/admin')
    await expectSection(page, markets)
    await page.reload()
    await expectSection(page, markets)
})

const accessCases: {
    name: string
    profile: Profile
    allowed: Section[]
}[] = [
    {
        name: 'ADMIN without bits',
        profile: { roles: ['ADMIN'], permissions: 0 },
        allowed: [analytics],
    },
    { name: 'ManageAssets (2)', profile: { roles: ['TRADER'], permissions: 2 }, allowed: [assets] },
    {
        name: 'ManageMarkets (1)',
        profile: { roles: ['TRADER'], permissions: 1 },
        allowed: [markets],
    },
    {
        name: 'ManageSimulation (8)',
        profile: { roles: ['TRADER'], permissions: 8 },
        allowed: [simulation],
    },
]

for (const item of accessCases) {
    test(`grants only its sections for ${item.name} and denies direct access`, async ({ page }) => {
        await openProfile(page, item.profile)

        await expectSection(page, item.allowed[0]!)
        await expectLinks(page, item.allowed)
        await expect(page.getByRole('link', { name: 'Управление', exact: true })).toBeVisible()

        for (const section of sections) {
            if (!item.allowed.includes(section)) {
                await expectForbidden(page, section.href)
            }
        }
    })
}

const noAccessCases: { name: string; profile: Profile }[] = [
    {
        name: 'ReadAnyAccount (4) only',
        profile: { roles: ['TRADER'], permissions: 4 },
    },
]

for (const item of noAccessCases) {
    test(`denies the admin panel for ${item.name}`, async ({ page }) => {
        await openProfile(page, item.profile)

        await expect(page).toHaveURL('/403')
        await expect(page.getByRole('heading', { name: /403/ })).toBeVisible()

        await expectForbidden(page, '/admin/assets')
        await expectForbidden(page, '/admin/markets')
        await expectForbidden(page, '/admin/simulation')
    })
}

test('shows only the remaining admin sections and removed URLs no longer exist', async ({
    page,
}) => {
    await openProfile(page, { roles: ['ADMIN'], permissions: 15 })
    await expectSection(page, assets)
    await expectLinks(page, sections)

    const nav = adminNav(page)
    await expect(nav.getByRole('link', { name: 'Аналитика', exact: true })).toHaveCount(1)
    await expect(nav.getByRole('link', { name: 'Счета пользователей', exact: true })).toHaveCount(0)

    for (const path of removedSections) {
        await page.goto(path)
        await expect(page).toHaveURL(path)
        await expect(page.getByRole('heading', { name: /404/ })).toBeVisible()
    }
})

test('navigates admin sections in order and restores the section on reload', async ({ page }) => {
    await openProfile(page, { roles: ['ADMIN'], permissions: 15 })
    await expectSection(page, assets)
    await expectLinks(page, sections)

    const nav = adminNav(page)
    for (const section of sections) {
        await nav.getByRole('link', { name: section.label, exact: true }).click()
        await expectSection(page, section)
    }

    await page.reload()
    await expectSection(page, analytics)
    await expectLinks(page, sections)
})

test('keeps admin sections within a 320px viewport', async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 640 })
    await openProfile(page, { roles: ['ADMIN'], permissions: 15 })

    for (const section of sections) {
        await page.goto(section.href)
        await expectSection(page, section)
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
            320,
        )
    }
})
