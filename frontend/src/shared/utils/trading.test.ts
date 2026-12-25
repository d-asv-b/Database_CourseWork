import { expect, it } from 'vitest'
import { formatDecimal, orderCost } from './decimal'
import { formatUtc } from './datetime'

it('keeps decimal products exact beyond JS and default Decimal precision', () => {
    expect(orderCost('9007199254740993.12345678', '0.1')).toBe('900719925474099.312345678')
    expect(orderCost('0.00000001', '0.00000001')).toBe('0.0000000000000001')
})

it('formats prices, quantities and missing values without rounding', () => {
    expect(formatDecimal('0.0000000100')).toBe('0.00000001')
    expect(formatDecimal('0')).toBe('0')
    expect(formatDecimal(null)).toBe('—')
})

it('renders execution time in UTC', () => {
    expect(formatUtc('2026-01-02T01:02:03+03:00')).toBe('22:02:03')
})
