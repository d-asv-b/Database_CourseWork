import type { Layout } from 'react-resizable-panels'

const key = 'trade.layout.v1'

interface TradeSizes {
    rows: Layout
    columns: Layout
    feed: Layout
    ordersCollapsed: boolean
}

export const defaults: TradeSizes = {
    rows: { workspace: 78, orders: 22 },
    columns: { chart: 62, market: 18, form: 20 },
    feed: { book: 60, trades: 40 },
    ordersCollapsed: false,
}

function valid(layout: Layout, reference: Layout) {
    const sizes = Object.keys(reference).map((id) => layout[id] ?? NaN)
    const total = sizes.reduce((sum, size) => sum + size, 0)

    return (
        Object.keys(layout).length === sizes.length &&
        sizes.every((size) => Number.isFinite(size) && size > 0) &&
        Math.abs(total - 100) < 0.01
    )
}

function validSizes(saved: TradeSizes) {
    return (
        typeof saved.ordersCollapsed === 'boolean' &&
        valid(saved.rows, defaults.rows) &&
        valid(saved.columns, defaults.columns) &&
        valid(saved.feed, defaults.feed)
    )
}

export function readSizes(): TradeSizes {
    try {
        const raw = localStorage.getItem(key)

        if (!raw) {
            return defaults
        }

        const saved = JSON.parse(raw)
        // В старом формате свёрнутая панель имела нулевую высоту.
        const collapsed = saved.rows.orders === 0
        const sizes = {
            rows: collapsed ? defaults.rows : saved.rows,
            columns: saved.columns,
            feed: saved.feed,
            ordersCollapsed: saved.ordersCollapsed ?? collapsed,
        }

        return validSizes(sizes) ? sizes : defaults
    } catch {
        return defaults
    }
}

export function saveSizes(changes: Partial<TradeSizes>) {
    try {
        localStorage.setItem(key, JSON.stringify({ ...readSizes(), ...changes }))
    } catch {
        // В приватном режиме размеры остаются в текущем окне.
    }
}
