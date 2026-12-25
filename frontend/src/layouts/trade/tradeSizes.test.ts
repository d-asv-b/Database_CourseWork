// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { defaults, readSizes, saveSizes } from './tradeSizes'

afterEach(() => {
    vi.restoreAllMocks()
    localStorage.clear()
})

it('keeps the expanded height when other panels change while orders are collapsed', () => {
    const rows = { workspace: 70, orders: 30 }
    saveSizes({ rows })
    saveSizes({ ordersCollapsed: true })
    saveSizes({ feed: { book: 45, trades: 55 } })

    expect(readSizes()).toMatchObject({ rows, ordersCollapsed: true })
    saveSizes({ ordersCollapsed: false })
    expect(readSizes().rows).toEqual(rows)
})

it('restores legacy collapsed layouts without losing custom columns', () => {
    const columns = { chart: 50, market: 25, form: 25 }
    localStorage.setItem(
        'trade.layout.v1',
        JSON.stringify({
            rows: { workspace: 100, orders: 0 },
            columns,
            feed: defaults.feed,
        }),
    )

    expect(readSizes()).toEqual({ ...defaults, columns, ordersCollapsed: true })
})

it('ignores invalid layouts and works without storage', () => {
    localStorage.setItem('trade.layout.v1', '{')
    expect(readSizes()).toEqual(defaults)
    saveSizes({ feed: { book: 40, trades: 70 } })
    expect(readSizes()).toEqual(defaults)

    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
        throw new Error('Storage unavailable')
    })
    expect(() => saveSizes({ ordersCollapsed: true })).not.toThrow()
})
