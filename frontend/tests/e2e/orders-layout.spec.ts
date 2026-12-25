import { expect, test, type Locator, type Page } from '@playwright/test'
import { expectTerminal, register, submitLogin } from './session.js'

type OrderStatus = 'OPEN' | 'PARTIALLY_FILLED' | 'FILLED' | 'CANCELED' | 'REJECTED'

function orderPage(kind: 'open' | 'history', before: string | null) {
    const start = before ? 25 : 1
    const count = before ? 8 : 24
    const items = Array.from({ length: count }, (_, index) => {
        const id = start + index
        const status: OrderStatus =
            kind === 'open'
                ? id % 3 === 0
                    ? 'PARTIALLY_FILLED'
                    : 'OPEN'
                : id % 2 === 0
                  ? 'CANCELED'
                  : 'FILLED'
        const filled = status === 'PARTIALLY_FILLED' ? '0.004' : status === 'OPEN' ? '0' : '0.01'

        return {
            id: String(id),
            market_id: '1',
            side: id % 2 ? 'BUY' : 'SELL',
            order_type: 'LIMIT',
            status,
            quantity: '0.01',
            filled_quantity: filled,
            remaining_quantity: status === 'OPEN' ? '0.01' : '0',
            price: String(30000 + id),
            created_at: `2026-01-01T12:${String(id % 60).padStart(2, '0')}:00Z`,
            updated_at: null,
            matching_pending: false,
        }
    })

    return { items, next_before: before ? null : `${kind}-next` }
}

async function stubOrders(page: Page) {
    await page.route('**/api/v1/orders*', async (route) => {
        if (route.request().method() !== 'GET') {
            return route.continue()
        }

        const url = new URL(route.request().url())
        if (!url.pathname.endsWith('/orders')) {
            return route.continue()
        }

        const openOnly = url.searchParams.get('open_only') === 'true'
        await route.fulfill({
            json: orderPage(openOnly ? 'open' : 'history', url.searchParams.get('before')),
        })
    })
    await page.route('**/markets/*/order-book?*', (route) =>
        route.fulfill({
            json: {
                asks: [],
                bids: [],
                spread: null,
                last_price: null,
                best_bid: null,
                best_ask: null,
            },
        }),
    )
    await page.route('**/markets/*/trades?*', (route) =>
        route.fulfill({ json: { items: [], next_before: null } }),
    )
    await page.route('**/markets/*/candles?*', (route) => route.fulfill({ json: { items: [] } }))
}

async function openOrders(page: Page) {
    const { password } = await register(page)
    await stubOrders(page)
    await submitLogin(page, password)
    await expectTerminal(page)

    const orders = page
        .getByRole('heading', { name: 'Мои ордера' })
        .locator('xpath=ancestor::section[1]')
    await expect(orders).toBeVisible()
    await expect(orders.getByTitle('Детали ордера №1', { exact: true })).toBeVisible()

    return orders
}

interface Box {
    top: number
    bottom: number
    left: number
    right: number
}

async function geometry(orders: Locator) {
    return orders.evaluate((section) => {
        const box = (element: Element | null | undefined): Box | null => {
            if (!element) {
                return null
            }
            const rect = element.getBoundingClientRect()
            return { top: rect.top, bottom: rect.bottom, left: rect.left, right: rect.right }
        }
        const all = [section, ...section.querySelectorAll<HTMLElement>('*')]
        const scrollers = all.filter((element) => {
            const style = getComputedStyle(element)
            return (
                /(auto|scroll)/.test(style.overflowY) &&
                element.scrollHeight > element.clientHeight + 1
            )
        })
        const scroller = scrollers.find((element) => element.scrollTop > 0) ?? scrollers[0] ?? null
        const next = [...section.querySelectorAll('button')].find(
            (button) => button.textContent?.trim() === 'Вперёд',
        )
        const firstRow = section.querySelector('tbody tr')
        const headerCell = section.querySelector<HTMLElement>('thead th')
        const headerStyle = headerCell ? getComputedStyle(headerCell) : null

        return {
            scrollableCount: scrollers.length,
            scroller: scroller
                ? {
                      tag: scroller.tagName,
                      className: String(scroller.className),
                      scrollTop: scroller.scrollTop,
                      clientHeight: scroller.clientHeight,
                      scrollHeight: scroller.scrollHeight,
                      box: box(scroller),
                  }
                : null,
            surface: getComputedStyle(section).backgroundColor,
            header: box(headerCell),
            headerStyle: headerStyle
                ? {
                      position: headerStyle.position,
                      top: headerStyle.top,
                      backgroundColor: headerStyle.backgroundColor,
                  }
                : null,
            heading: box(section.querySelector('h2')),
            tabs: box(section.querySelector('[role="tablist"]')),
            next: box(next),
            row: box(firstRow),
        }
    })
}

async function wheelList(page: Page, orders: Locator, delta: number) {
    const target = await orders.evaluate((section) => {
        const all = [section, ...section.querySelectorAll<HTMLElement>('*')]
        const scroller = all.find((element) => {
            const style = getComputedStyle(element)
            return (
                /(auto|scroll)/.test(style.overflowY) &&
                element.scrollHeight > element.clientHeight + 1
            )
        })
        if (!scroller) {
            throw new Error('Внутри «Мои ордера» нет прокручиваемого списка')
        }
        const rect = scroller.getBoundingClientRect()
        return { x: rect.left + rect.width / 2, y: rect.top + Math.min(rect.height / 2, 12) }
    })
    await page.mouse.move(target.x, target.y)
    await page.mouse.wheel(0, delta)
}

function expectFixed(before: Box | null, after: Box | null) {
    expect(before).not.toBeNull()
    expect(after).not.toBeNull()
    expect(Math.abs(after!.top - before!.top)).toBeLessThanOrEqual(1)
}

function alphaOf(color: string) {
    const match = /rgba?\(([^)]+)\)/.exec(color)
    if (!match?.[1]) {
        throw new Error(`Не удалось разобрать цвет: ${color}`)
    }
    const parts = match[1].split(',').map((part) => Number(part.trim()))
    return parts.length < 4 ? 1 : (parts[3] ?? 1)
}

type Geometry = Awaited<ReturnType<typeof geometry>>

function expectStickyHeader(state: Geometry) {
    expect(state.header).not.toBeNull()
    expect(state.headerStyle).not.toBeNull()
    expect(state.headerStyle!.position).toBe('sticky')
    expect(state.headerStyle!.top).toBe('0px')
    expect(state.headerStyle!.backgroundColor).toBe(state.surface)
    expect(alphaOf(state.headerStyle!.backgroundColor)).toBe(1)
}

function expectHeaderPinned(state: Geometry) {
    expectStickyHeader(state)
    expect(state.scroller?.box).toBeTruthy()
    expect(state.header!.top).toBeGreaterThanOrEqual(state.scroller!.box!.top - 1)
    expect(state.header!.top).toBeLessThanOrEqual(state.scroller!.box!.top + 1)
}

test('keeps the orders heading, tabs and pager fixed while the list scrolls and preserves history after collapse', async ({
    page,
}) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    const orders = await openOrders(page)

    const initial = await geometry(orders)
    expect(initial.scroller).not.toBeNull()
    expect(initial.scrollableCount).toBe(1)
    expect(initial.scroller!.scrollHeight).toBeGreaterThan(initial.scroller!.clientHeight)
    expect(initial.next).not.toBeNull()
    expect(initial.next!.bottom).toBeLessThanOrEqual(900)
    expectStickyHeader(initial)

    await wheelList(page, orders, 600)
    await expect
        .poll(async () => (await geometry(orders)).scroller?.scrollTop ?? 0)
        .toBeGreaterThan(0)

    const scrolled = await geometry(orders)
    expectFixed(initial.heading, scrolled.heading)
    expectFixed(initial.tabs, scrolled.tabs)
    expectFixed(initial.next, scrolled.next)
    expectFixed(initial.header, scrolled.header)
    expectHeaderPinned(scrolled)
    expect(scrolled.row!.top).toBeLessThan(initial.row!.top - 5)
    await expect(orders.getByRole('button', { name: 'Вперёд' })).toBeInViewport()
    await orders.getByRole('button', { name: 'Вперёд' }).click()
    await expect(orders.getByText('Страница 2')).toBeVisible()
    await expect(orders.getByTitle('Детали ордера №25', { exact: true })).toBeVisible()

    await orders.getByRole('tab', { name: 'История' }).click()
    await expect(orders.getByTitle('Детали ордера №1', { exact: true })).toBeVisible()
    await expect(orders.getByRole('tab', { name: 'История' })).toHaveAttribute(
        'aria-selected',
        'true',
    )
    const historyBefore = await geometry(orders)
    expect(historyBefore.scroller!.scrollHeight).toBeGreaterThan(
        historyBefore.scroller!.clientHeight,
    )
    expectStickyHeader(historyBefore)

    await wheelList(page, orders, 600)
    await expect
        .poll(async () => (await geometry(orders)).scroller?.scrollTop ?? 0)
        .toBeGreaterThan(0)
    const historyScrolled = await geometry(orders)
    expectFixed(historyBefore.heading, historyScrolled.heading)
    expectFixed(historyBefore.tabs, historyScrolled.tabs)
    expectFixed(historyBefore.next, historyScrolled.next)
    expectFixed(historyBefore.header, historyScrolled.header)
    expectHeaderPinned(historyScrolled)
    expect(historyScrolled.row!.top).toBeLessThan(historyBefore.row!.top - 5)

    await page.getByRole('button', { name: 'Свернуть ордера' }).click()
    await expect(page.getByRole('button', { name: 'Развернуть ордера' })).toBeVisible()
    await expect(orders.getByRole('tab', { name: 'История' })).toBeHidden()
    await expect(orders.getByRole('button', { name: 'Детали' }).first()).toBeHidden()
    await expect(orders.getByRole('button', { name: 'Вперёд' })).toBeHidden()

    const focusLeftHiddenButtons = await orders.evaluate((section) => {
        const candidates = [
            ...section.querySelectorAll<HTMLElement>('button, [role="tab"]'),
        ].filter(
            (element) =>
                element.getAttribute('role') === 'tab' ||
                /Детали|Вперёд|Назад/.test(element.textContent ?? ''),
        )
        return candidates.filter((element) => {
            element.focus()
            return document.activeElement === element
        }).length
    })
    expect(focusLeftHiddenButtons).toBe(0)

    await page.getByRole('button', { name: 'Развернуть ордера' }).click()
    await expect(page.getByRole('button', { name: 'Свернуть ордера' })).toBeVisible()
    await expect(orders.getByRole('tab', { name: 'История' })).toHaveAttribute(
        'aria-selected',
        'true',
    )
    await expect(orders.getByRole('tab', { name: 'Открытые ордера' })).toHaveAttribute(
        'aria-selected',
        'false',
    )
    await expect(orders.getByTitle('Детали ордера №1', { exact: true })).toBeVisible()

    await orders.getByRole('tab', { name: 'Открытые ордера' }).click()
    await expect(orders.getByRole('tab', { name: 'Открытые ордера' })).toHaveAttribute(
        'aria-selected',
        'true',
    )
    await expect(orders.getByTitle('Отменить ордер №1', { exact: true })).toBeVisible()

    await page.setViewportSize({ width: 1280, height: 640 })
    await expect
        .poll(async () => (await geometry(orders)).scroller?.clientHeight ?? 0)
        .toBeGreaterThan(0)
    const compactBefore = await geometry(orders)
    expect(compactBefore.scroller!.scrollHeight).toBeGreaterThan(
        compactBefore.scroller!.clientHeight,
    )
    expect(compactBefore.heading!.top).toBeGreaterThanOrEqual(0)
    expect(compactBefore.next!.bottom).toBeLessThanOrEqual(640)
    expectStickyHeader(compactBefore)
    await wheelList(page, orders, 500)
    await expect
        .poll(async () => (await geometry(orders)).scroller?.scrollTop ?? 0)
        .toBeGreaterThan(0)
    const compactAfter = await geometry(orders)
    expectFixed(compactBefore.heading, compactAfter.heading)
    expectFixed(compactBefore.tabs, compactAfter.tabs)
    expectFixed(compactBefore.next, compactAfter.next)
    expectFixed(compactBefore.header, compactAfter.header)
    expectHeaderPinned(compactAfter)
    expect(compactAfter.row!.top).toBeLessThan(compactBefore.row!.top - 5)
    await expect(orders.getByRole('button', { name: 'Вперёд' })).toBeInViewport()
})

test('scrolls only the order list on narrow screens and keeps table overflow inside the table', async ({
    page,
}) => {
    await page.setViewportSize({ width: 320, height: 640 })
    const orders = await openOrders(page)
    await orders.scrollIntoViewIfNeeded()

    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320)

    const horizontal = await orders.evaluate((section) => {
        const all = [section, ...section.querySelectorAll<HTMLElement>('*')]
        const horizontalScrollers = all.filter((element) => {
            const style = getComputedStyle(element)
            return (
                /(auto|scroll)/.test(style.overflowX) &&
                element.scrollWidth > element.clientWidth + 1
            )
        })
        const verticalScrollers = all.filter((element) => {
            const style = getComputedStyle(element)
            return (
                /(auto|scroll)/.test(style.overflowY) &&
                element.scrollHeight > element.clientHeight + 1
            )
        })
        const scroller = horizontalScrollers[0]
        const header = section.querySelector('thead th')
        const cell = section.querySelector('tbody td')
        const tableContainer = section.querySelector('[data-slot="table-container"]')
        if (!scroller || !header || !cell || !tableContainer) {
            throw new Error('Не найден единый контейнер прокрутки таблицы ордеров')
        }
        const headerLeft = header.getBoundingClientRect().left
        const cellLeft = cell.getBoundingClientRect().left
        const headerTop = header.getBoundingClientRect().top
        scroller.scrollLeft = 120

        return {
            overflowX: getComputedStyle(scroller).overflowX,
            overflowY: getComputedStyle(scroller).overflowY,
            horizontalCount: horizontalScrollers.length,
            sameVerticalScroller:
                verticalScrollers.length === 1 && verticalScrollers[0] === scroller,
            tableContainerOverflowX: getComputedStyle(tableContainer).overflowX,
            scrollWidth: scroller.scrollWidth,
            clientWidth: scroller.clientWidth,
            scrollLeft: scroller.scrollLeft,
            headerDelta: header.getBoundingClientRect().left - headerLeft,
            cellDelta: cell.getBoundingClientRect().left - cellLeft,
            headerTopDelta: header.getBoundingClientRect().top - headerTop,
        }
    })
    expect(horizontal.overflowX).toBe('auto')
    expect(horizontal.overflowY).toBe('auto')
    expect(horizontal.horizontalCount).toBe(1)
    expect(horizontal.sameVerticalScroller).toBe(true)
    expect(horizontal.tableContainerOverflowX).toBe('visible')
    expect(horizontal.scrollWidth).toBeGreaterThan(horizontal.clientWidth)
    expect(horizontal.scrollLeft).toBeGreaterThan(0)
    expect(Math.abs(horizontal.headerDelta - horizontal.cellDelta)).toBeLessThanOrEqual(1)
    expect(Math.abs(horizontal.headerDelta + horizontal.scrollLeft)).toBeLessThanOrEqual(1)
    expect(Math.abs(horizontal.headerTopDelta)).toBeLessThanOrEqual(1)
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320)

    // Прокрутка списка по горизонтали не должна уводить заголовок и вкладки.
    await orders.evaluate((section) => {
        const all = [section, ...section.querySelectorAll<HTMLElement>('*')]
        const scroller = all.find((element) => {
            const style = getComputedStyle(element)
            return (
                /(auto|scroll)/.test(style.overflowY) &&
                element.scrollHeight > element.clientHeight + 1
            )
        })
        if (scroller) {
            scroller.scrollLeft = 0
        }
    })
    const before = await geometry(orders)
    expect(before.scroller).not.toBeNull()
    expect(before.scroller!.scrollHeight).toBeGreaterThan(before.scroller!.clientHeight)
    expect(before.next).not.toBeNull()
    expectStickyHeader(before)

    await wheelList(page, orders, 500)
    await expect
        .poll(async () => (await geometry(orders)).scroller?.scrollTop ?? 0)
        .toBeGreaterThan(0)
    const after = await geometry(orders)
    expectFixed(before.heading, after.heading)
    expectFixed(before.tabs, after.tabs)
    expectFixed(before.next, after.next)
    expectFixed(before.header, after.header)
    expectHeaderPinned(after)
    expect(after.row!.top).toBeLessThan(before.row!.top - 5)
    await expect(orders.getByRole('button', { name: 'Вперёд' })).toBeInViewport()
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320)

    await page.setViewportSize({ width: 768, height: 700 })
    await orders.scrollIntoViewIfNeeded()
    await orders.evaluate((section) => {
        const all = [section, ...section.querySelectorAll<HTMLElement>('*')]
        const scroller = all.find((element) => {
            const style = getComputedStyle(element)
            return (
                /(auto|scroll)/.test(style.overflowY) &&
                element.scrollHeight > element.clientHeight + 1
            )
        })
        if (scroller) {
            scroller.scrollTop = 0
            scroller.scrollLeft = 0
        }
    })
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(768)
    const tabletBefore = await geometry(orders)
    expect(tabletBefore.scroller).not.toBeNull()
    expect(tabletBefore.scroller!.scrollHeight).toBeGreaterThan(tabletBefore.scroller!.clientHeight)
    expect(tabletBefore.next).not.toBeNull()
    expectStickyHeader(tabletBefore)
    await wheelList(page, orders, 500)
    await expect
        .poll(async () => (await geometry(orders)).scroller?.scrollTop ?? 0)
        .toBeGreaterThan(0)
    const tabletAfter = await geometry(orders)
    expectFixed(tabletBefore.heading, tabletAfter.heading)
    expectFixed(tabletBefore.tabs, tabletAfter.tabs)
    expectFixed(tabletBefore.next, tabletAfter.next)
    expectFixed(tabletBefore.header, tabletAfter.header)
    expectHeaderPinned(tabletAfter)
    expect(tabletAfter.row!.top).toBeLessThan(tabletBefore.row!.top - 5)
    await expect(orders.getByRole('button', { name: 'Вперёд' })).toBeInViewport()
})
