import type { createApiClient } from '@/shared/api/client'
import type { components } from '@/shared/api/generated'

export const reports = { trades: 'Сделки', orders: 'Заявки', transfers: 'Переводы', book: 'Стакан' }
export type Report = keyof typeof reports
type Interval = components['parameters']['Interval']
export const minutes = {
    '1m': 1,
    '5m': 5,
    '15m': 15,
    '1h': 60,
    '4h': 240,
    '1d': 1440,
} satisfies Record<Interval, number>
export type Filters = { market: string; from: string; to: string; interval: Interval }

export function initialFilters(): Filters {
    const end = (Math.floor(Date.now() / 60000) + 1) * 60000
    const format = (time: number) => new Date(time).toISOString().slice(0, 16)

    return { market: '', from: format(end - 86400000), to: format(end), interval: '1h' }
}

export function validate(report: Report, filters: Filters) {
    const { market, from, to, interval } = filters
    if (report !== 'transfers' && market) {
        const valid = /^[1-9]\d{0,18}$/.test(market) && BigInt(market) <= 9223372036854775807n
        if (!valid) {
            return 'Укажите положительный ID рынка в пределах bigint.'
        }
    }

    if (report === 'book') {
        return null
    }

    const start = Date.parse(from + 'Z')
    const end = Date.parse(to + 'Z')
    if (!(start < end)) {
        return 'Начало периода должно быть раньше конца.'
    }

    // Сервер учитывает и неполные интервалы на границах периода.
    const step = minutes[interval] * 60000
    if (Math.ceil(end / step) - Math.floor(start / step) > 500) {
        return 'Больше 500 интервалов. Сократите период или увеличьте шаг.'
    }

    return null
}

export const pageSize = 25
type Request = ReturnType<typeof createApiClient>['request']

export async function loadReport(
    request: Request,
    report: Report,
    filters: Filters,
    offset: number,
    signal: AbortSignal,
) {
    // Дополнительная строка показывает, есть ли следующая страница.
    const page = { limit: pageSize + 1, offset }
    const market = filters.market ? { market_id: filters.market } : {}
    if (report === 'book') {
        const { items } = await request('GET', '/admin/analytics/book', {
            query: { ...page, ...market },
            signal,
        })

        return {
            headers: ['Рынок', 'Покупка', 'Продажа', 'Спред', 'Объём покупок', 'Объём продаж'],
            rows: items.map((i) => [
                i.market_id,
                i.best_bid,
                i.best_ask,
                i.spread,
                i.bid_depth,
                i.ask_depth,
            ]),
        }
    }

    const range = {
        ...page,
        from: filters.from + ':00Z',
        to: filters.to + ':00Z',
        interval: filters.interval,
    }
    const query = { ...range, ...market }
    if (report === 'transfers') {
        const { items } = await request('GET', '/admin/analytics/transfers', {
            query: range,
            signal,
        })

        return {
            headers: ['Начало (UTC)', 'Актив', 'Операция', 'Переводы', 'Сумма'],
            rows: items.map((i) => [
                i.start,
                i.asset_id,
                i.direction === 'DEPOSIT' ? 'Пополнение' : 'Вывод',
                i.transfer_count,
                i.amount,
            ]),
        }
    }

    if (report === 'orders') {
        const { items } = await request('GET', '/admin/analytics/orders', { query, signal })

        return {
            headers: ['Начало (UTC)', 'Рынок', 'Статус', 'Заявки', 'Среднее время жизни, с'],
            rows: items.map((i) => [
                i.start,
                i.market_id,
                i.status,
                i.order_count,
                i.avg_lifetime_seconds,
            ]),
        }
    }

    const { items } = await request('GET', '/admin/analytics/trades', { query, signal })

    return {
        headers: [
            'Начало (UTC)',
            'Рынок',
            'Сделки',
            'Объём',
            'Оборот',
            'Минимум',
            'Максимум',
            'VWAP',
        ],
        rows: items.map((i) => [
            i.start,
            i.market_id,
            i.trade_count,
            i.volume,
            i.turnover,
            i.low,
            i.high,
            i.vwap,
        ]),
    }
}
