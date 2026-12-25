import Decimal from 'decimal.js'
import type { Operation } from '@/shared/api/contract'
import type { components } from '@/shared/api/generated'

export type Candle = components['schemas']['Candle']
type Range = Operation<'/markets/{id}/candles', 'GET'>['parameters']['query']
export type Interval = Range['interval']
const minutes: Record<Interval, number> = {
    '1m': 1,
    '5m': 5,
    '15m': 15,
    '1h': 60,
    '4h': 240,
    '1d': 1440,
}
export const intervals = Object.keys(minutes) as Interval[]

export function candleRange(interval: Interval, now = Date.now()): Range {
    const step = minutes[interval] * 60_000
    const end = (Math.floor(now / step) + 1) * step

    return {
        interval,
        from: new Date(end - 500 * step).toISOString(),
        to: new Date(end).toISOString(),
    }
}

// TanStack Query сохраняет ссылки неизменённых элементов ответа.
export function canUpdateLast(previous: Candle[], next: Candle[]) {
    const last = next.at(-1)
    const old = previous.at(-1)
    if (!last || !old) {
        return false
    }

    const append =
        next.length === previous.length + 1 && Date.parse(last.start) > Date.parse(old.start)
    const replace = next.length === previous.length && last.start === old.start

    return (append || replace) && next.slice(0, -1).every((item, i) => item === previous[i])
}

// Встроенный форматтер Lightweight Charts поддерживает до 16 знаков.
// Для более мелких шагов рисуем в единицах последнего десятичного разряда.
export function chartPrices(tick: string) {
    const step = new Decimal(tick)
    const precision = step.decimalPlaces()

    if (precision <= 16) {
        return {
            convert: Number,
            format: { type: 'price' as const, minMove: step.toNumber(), precision },
        }
    }

    const scale = new Decimal(10).pow(precision)

    return {
        convert: (value: string) => new Decimal(value).times(scale).toNumber(),
        format: {
            type: 'custom' as const,
            minMove: 1,
            formatter: (value: number) => new Decimal(value).div(scale).toFixed(precision),
        },
    }
}

export function candleDirection({ open, close }: Pick<Candle, 'open' | 'close'>) {
    const direction = new Decimal(close).cmp(open)

    if (direction === 0) {
        return 'neutral'
    }

    return direction > 0 ? 'buy' : 'sell'
}

export const initialSpacing = 10
export const rightOffset = 3

export function shouldFitCandles(previousCount: number, count: number, width: number) {
    return previousCount === 0 && count > 0 && (count + rightOffset) * initialSpacing < width
}
