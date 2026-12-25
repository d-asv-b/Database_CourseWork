import Decimal from 'decimal.js'
import type { MarketPair } from '@/features/market/types'
import type { Order } from './types'

// NUMERIC(40,20) должен отображаться без округления через number.
const Amount = Decimal.clone({ precision: 80 })

export function formatOrderAmount(value: string | null | undefined) {
    if (value == null) {
        return '—'
    }

    try {
        return new Amount(value).toFixed()
    } catch {
        return '—'
    }
}

export function orderQuantities(order: Pick<Order, 'quantity' | 'filled_quantity'>) {
    const quantity = formatOrderAmount(order.quantity)
    const filled = formatOrderAmount(order.filled_quantity)
    return {
        quantity,
        filled,
        remaining:
            quantity === '—' || filled === '—' ? '—' : new Amount(quantity).minus(filled).toFixed(),
    }
}

const orderTime = new Intl.DateTimeFormat('ru-RU', {
    timeZone: 'UTC',
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
})

export function formatOrderTime(value: string | null | undefined) {
    if (!value) {
        return '—'
    }

    const date = new Date(value)

    return Number.isNaN(date.getTime()) ? '—' : orderTime.format(date)
}

const sides: Record<string, string> = {
    BUY: 'Покупка',
    SELL: 'Продажа',
}

const types: Record<string, string> = {
    LIMIT: 'Лимитная',
    MARKET: 'Рыночная',
}

export function sideLabel(value: string) {
    return sides[value] ?? value
}

export function typeLabel(value: string) {
    return types[value] ?? value
}

export function orderPairLabel(pairs: MarketPair[], marketId: string) {
    const pair = pairs.find((candidate) => candidate.market.id === marketId)

    return pair ? `${pair.base}/${pair.quote}` : `Рынок #${marketId}`
}
