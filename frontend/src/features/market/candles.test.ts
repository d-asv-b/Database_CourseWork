import { describe, expect, it } from 'vitest'
import {
    chartPrices,
    candleDirection,
    shouldFitCandles,
    candleRange,
    intervals,
    canUpdateLast,
} from './candles'

describe('UTC candle window', () => {
    it.each(intervals)('includes the live %s candle without exceeding 500 buckets', (interval) => {
        const now = Date.parse('2026-12-25T17:21:45.123Z')
        const range = candleRange(interval, now)
        const step =
            { '1m': 60, '5m': 300, '15m': 900, '1h': 3600, '4h': 14400, '1d': 86400 }[interval] *
            1000
        const end = Date.parse(range.to)
        expect(end % step).toBe(0)
        expect(end - now).toBeGreaterThan(0)
        expect(end - now).toBeLessThanOrEqual(step)
        expect(end - Date.parse(range.from)).toBe(500 * step)
    })

    it('rolls over at the exact start of a new minute', () => {
        const now = Date.parse('2026-01-01T00:00:00Z')
        expect(Date.parse(candleRange('1m', now).to)).toBe(now + 60000)
    })
})

it('only updates the tail when earlier candle references are unchanged', () => {
    const first = {
        start: '2026-01-01T00:00:00Z',
        open: '1',
        high: '2',
        low: '1',
        close: '2',
        volume: '3',
    }
    const second = { ...first, start: '2026-01-01T00:01:00Z' }
    const updated = { ...second, volume: '4' }
    expect(canUpdateLast([first], [first, second])).toBe(true)
    expect(canUpdateLast([first, second], [first, updated])).toBe(true)
    expect(canUpdateLast([first, second], [{ ...first, volume: '5' }, updated])).toBe(false)
    expect(canUpdateLast([first], [second])).toBe(false)
})

it('keeps regular prices on the native scale up to 16 decimal places', () => {
    expect(chartPrices('0.0100').format).toEqual({ type: 'price', minMove: 0.01, precision: 2 })
    expect(chartPrices('1e-16').format.type).toBe('price')
})

it.each([17, 18, 19, 20])(
    'formats tiny ticks at precision %i without the native formatter',
    (precision) => {
        const value = '0.' + '0'.repeat(precision - 1) + '7'
        const { format, convert } = chartPrices('1e-' + precision)

        if (format.type !== 'custom') {
            throw new Error('Expected a custom price formatter')
        }

        expect(convert(value)).toBe(7)
        expect(format.formatter(convert(value))).toBe(value)
    },
)

it('compares original decimal prices before converting them for rendering', () => {
    const open = '1.00'
    expect(candleDirection({ open, close: '1' })).toBe('neutral')
    expect(candleDirection({ open, close: '1.00000000000000000001' })).toBe('buy')
    expect(candleDirection({ open, close: '0.99999999999999999999' })).toBe('sell')
})

it('only fits short series at first load and preserves zoom on refresh', () => {
    expect(shouldFitCandles(0, 8, 600)).toBe(true)
    expect(shouldFitCandles(0, 500, 600)).toBe(false)
    expect(shouldFitCandles(8, 8, 600)).toBe(false)
    expect(shouldFitCandles(8, 9, 600)).toBe(false)
})
