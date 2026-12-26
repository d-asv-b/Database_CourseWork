import { describe, expect, it } from 'vitest'
import { validate, type Filters } from './reports'

const period: Filters = {
    market: '',
    from: '2026-01-01T00:01',
    to: '2026-01-02T17:40',
    interval: '5m',
}

describe('analytics filters', () => {
    it('counts partial buckets against the server limit of 500', () => {
        expect(validate('trades', period)).toBeNull()
        expect(validate('orders', { ...period, to: '2026-01-02T17:41' })).toMatch(/500/)
    })

    it('ignores dates only for current depth', () => {
        const empty = { ...period, to: period.from }

        expect(validate('transfers', empty)).toMatch(/раньше/)
        expect(validate('book', empty)).toBeNull()
    })

    it('validates exact market IDs and ignores the market for transfers', () => {
        const invalid = { ...period, market: '9223372036854775808' }

        expect(validate('book', { ...period, market: '9223372036854775807' })).toBeNull()
        expect(validate('trades', invalid)).toMatch(/ID/)
        expect(validate('transfers', invalid)).toBeNull()
    })
})
