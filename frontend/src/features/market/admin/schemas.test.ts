import { describe, expect, it } from 'vitest'
import type { Asset, Market, NewMarket } from './types'
import { createMarketSchema } from './schemas'

const assets: readonly Asset[] = [
    { id: '1', symbol: 'BTC', name: 'Биткоин', decimals: 8 },
    { id: '2', symbol: 'USDT', name: 'Tether', decimals: 6 },
    { id: '3', symbol: 'RUB', name: 'Рубль', decimals: 0 },
    { id: '4', symbol: 'ETH', name: 'Эфир', decimals: 18 },
    { id: '5', symbol: 'USD', name: 'Доллар', decimals: 20 },
    { id: '6', symbol: 'EUR', name: 'Евро', decimals: 2 },
    { id: '7', symbol: 'MAX', name: 'Максимум', decimals: 20 },
]

const schema = createMarketSchema(assets)
const valid = {
    base_asset_id: '1',
    quote_asset_id: '2',
    tick_size: '0.01',
    quantity_step: '0.01',
    min_quantity: '0.01',
}

function rejects(input: unknown, path?: (string | number)[]) {
    const result = schema.safeParse(input)
    expect(result.success).toBe(false)
    if (!result.success && path !== undefined) {
        expect(result.error.issues.some((issue) => issue.path.join('.') === path.join('.'))).toBe(
            true,
        )
    }
    return result
}

describe('createMarketSchema', () => {
    it('returns NewMarket with normalized string values', () => {
        const value: NewMarket = schema.parse({
            base_asset_id: ' 1 ',
            quote_asset_id: '2',
            tick_size: ' 0,01 ',
            quantity_step: '0,010',
            min_quantity: '0,01',
        })

        expect(value).toEqual({
            base_asset_id: '1',
            quote_asset_id: '2',
            tick_size: '0.01',
            quantity_step: '0.010',
            min_quantity: '0.01',
        })
        expect(Object.values(value).every((item) => typeof item === 'string')).toBe(true)
    })

    it('accepts both directions of the pair from the catalog', () => {
        expect(schema.safeParse(valid).success).toBe(true)
        expect(
            schema.safeParse({
                ...valid,
                base_asset_id: '2',
                quote_asset_id: '1',
            }).success,
        ).toBe(true)
    })

    it('accepts saved ids and parameters of an existing market in the edit form', () => {
        const saved: Market = {
            id: '11',
            base_asset_id: '3',
            quote_asset_id: '4',
            tick_size: '1',
            quantity_step: '1',
            min_quantity: '1',
            status: 'INACTIVE',
        }

        expect(
            schema.parse({
                base_asset_id: saved.base_asset_id,
                quote_asset_id: saved.quote_asset_id,
                tick_size: saved.tick_size,
                quantity_step: saved.quantity_step,
                min_quantity: saved.min_quantity,
            }),
        ).toEqual({
            base_asset_id: '3',
            quote_asset_id: '4',
            tick_size: '1',
            quantity_step: '1',
            min_quantity: '1',
        })
    })

    it.each([
        { base_asset_id: '999', quote_asset_id: '2' },
        { base_asset_id: '1', quote_asset_id: '999' },
        { base_asset_id: '1', quote_asset_id: '1' },
        { base_asset_id: '3', quote_asset_id: '3' },
        { base_asset_id: '', quote_asset_id: '2' },
        { base_asset_id: '1', quote_asset_id: '' },
        { base_asset_id: '01', quote_asset_id: '2' },
    ])('rejects an unavailable or non-distinct pair %j', (ids) => {
        rejects({ ...valid, ...ids })
    })

    it('validates both ids against the passed catalog only', () => {
        const [first] = assets
        const limited = createMarketSchema(first ? [first] : [])
        expect(limited.safeParse(valid).success).toBe(false)
        expect(createMarketSchema([]).safeParse(valid).success).toBe(false)
        expect(
            limited.safeParse({ ...valid, quote_asset_id: '1', base_asset_id: '1' }).success,
        ).toBe(false)
    })

    it('reports Russian messages for an unknown or equal pair', () => {
        const unknown = rejects({ ...valid, base_asset_id: '999' })
        expect(unknown.success ? [] : unknown.error.issues[0]?.message).toBe(
            'Выберите базовый актив из справочника.',
        )

        const equal = rejects({ ...valid, quote_asset_id: '1' })
        expect(equal.success ? [] : equal.error.issues[0]?.message).toBe(
            'Базовый и котируемый активы должны различаться.',
        )
    })

    it.each(['base_asset_id', 'quote_asset_id', 'tick_size', 'quantity_step', 'min_quantity'])(
        'requires string input for %s',
        (field) => {
            rejects({ ...valid, [field]: 1 })
            rejects({ ...valid, [field]: null })
            const missing: Record<string, string> = { ...valid }
            delete missing[field]
            rejects(missing)
        },
    )

    it.each([
        '1',
        '0.00000000000000000001',
        '99999999999999999999',
        '12345678901234567890.12345678901234567890',
        '00000000000000000001',
    ])('accepts tick size at the decimal boundaries %j', (tick_size) => {
        expect(
            schema.safeParse({
                base_asset_id: '3',
                quote_asset_id: '5',
                tick_size,
                quantity_step: '1',
                min_quantity: '1',
            }).success,
        ).toBe(true)
    })

    it.each([
        '',
        ' ',
        '0',
        '0.00000000000000000000',
        '-1',
        '+1',
        '1e2',
        '.5',
        '1.',
        '1.2.3',
        '1,2,3',
        '123456789012345678901',
        '0.123456789012345678901',
        '10 5',
        'abc',
        'NaN',
        'Infinity',
        '0,0',
    ])('rejects invalid positive decimal %j', (tick_size) => {
        rejects(
            {
                base_asset_id: '3',
                quote_asset_id: '5',
                tick_size,
                quantity_step: '1',
                min_quantity: '1',
            },
            ['tick_size'],
        )
    })

    it.each(['tick_size', 'quantity_step', 'min_quantity'] as const)(
        'accepts the same decimal boundaries and comma normalization for %s',
        (field) => {
            function input(value: string) {
                if (field === 'quantity_step') {
                    return {
                        base_asset_id: '5',
                        quote_asset_id: '7',
                        tick_size: '1',
                        quantity_step: value,
                        min_quantity: value,
                    }
                }

                if (field === 'min_quantity') {
                    return {
                        base_asset_id: '5',
                        quote_asset_id: '7',
                        tick_size: '1',
                        quantity_step: '0.00000000000000000001',
                        min_quantity: value,
                    }
                }

                return {
                    base_asset_id: '5',
                    quote_asset_id: '7',
                    tick_size: value,
                    quantity_step: '1',
                    min_quantity: '1',
                }
            }

            const values = [
                '1',
                '0.00000000000000000001',
                '99999999999999999999',
                '12345678901234567890.12345678901234567890',
                '00000000000000000001',
            ]

            for (const value of values) {
                const result = schema.safeParse(input(value))
                expect(result.success, `accepted ${field}=${value}`).toBe(true)
                expect(result.success ? typeof result.data[field] : null).toBe('string')
            }

            const comma = schema.safeParse(input(' 1,5 '))
            expect(comma.success, `accepted comma for ${field}`).toBe(true)
            expect(comma.success ? comma.data[field] : null).toBe('1.5')
        },
    )

    it.each([
        ['3', '5', '1', true],
        ['3', '5', '0.1', false],
        ['1', '5', '0.00000001', true],
        ['1', '5', '0.000000001', false],
        ['5', '7', '0.00000000000000000001', true],
    ] as const)(
        'checks quantity step precision for base %s and quote %s with step %s',
        (base_asset_id, quote_asset_id, quantity_step, accepted) => {
            const result = schema.safeParse({
                base_asset_id,
                quote_asset_id,
                tick_size: '1',
                quantity_step,
                min_quantity: quantity_step,
            })

            expect(result.success).toBe(accepted)
            if (!result.success) {
                expect(result.error.issues[0]?.path).toEqual(['quantity_step'])
                expect(result.error.issues[0]?.message).toBe(
                    'Шаг количества превышает точность базового актива.',
                )
            }
        },
    )

    it.each([
        ['3', '6', '0.001', '1', false],
        ['3', '6', '0.001', '10', true],
        ['3', '6', '0.001', '100', true],
        ['3', '6', '0.01', '1', true],
        ['4', '3', '0.01', '10', false],
        ['4', '3', '0.01', '100', true],
        ['4', '5', '0.00000000000000000001', '1', true],
        ['4', '5', '0.00000000000000000001', '0.01', false],
        ['4', '6', '0.1', '0.3', true],
    ] as const)(
        'checks exact tick size and step cost for base %s, quote %s, tick %s, step %s',
        (base_asset_id, quote_asset_id, tick_size, quantity_step, accepted) => {
            const result = schema.safeParse({
                base_asset_id,
                quote_asset_id,
                tick_size,
                quantity_step,
                min_quantity: quantity_step,
            })

            expect(result.success, `${tick_size} * ${quantity_step}`).toBe(accepted)
            if (!result.success && !accepted) {
                expect(result.error.issues.some((issue) => issue.path[0] === 'tick_size')).toBe(
                    true,
                )
            }
        },
    )

    it.each([
        ['0.5', '0.5', true],
        ['0.5', '1', true],
        ['0.5', '1.5', true],
        ['0.5', '0.25', false],
        ['0.1', '0.3', true],
        ['0.3', '0.1', false],
        ['1', '9007199254740993', true],
        ['2', '9007199254740993', false],
        ['0.10000000000000000000', '0.30000000000000000000', true],
    ] as const)(
        'checks that min quantity %s is a positive multiple of step %s',
        (quantity_step, min_quantity, accepted) => {
            const result = schema.safeParse({
                base_asset_id: '4',
                quote_asset_id: '5',
                tick_size: '1',
                quantity_step,
                min_quantity,
            })

            expect(result.success).toBe(accepted)
            if (!result.success) {
                expect(result.error.issues.some((issue) => issue.path[0] === 'min_quantity')).toBe(
                    true,
                )
            }
        },
    )

    it('keeps exact large decimals instead of converting them to Number', () => {
        const large = {
            base_asset_id: '3',
            quote_asset_id: '5',
            tick_size: '9007199254740993',
            quantity_step: '1',
            min_quantity: '9007199254740993',
        }

        const parsed = schema.parse(large)
        expect(parsed).toEqual(large)
        expect(
            schema.safeParse({ ...large, tick_size: '9007199254740993,00000000000000000001' })
                .success,
        ).toBe(true)
    })

    it('allows minimum quantity equal to step and trailing zeros up to 20 digits', () => {
        expect(
            schema.safeParse({
                base_asset_id: '5',
                quote_asset_id: '7',
                tick_size: '1',
                quantity_step: '0.00000000000000000001',
                min_quantity: '0.00000000000000000001',
            }).success,
        ).toBe(true)
    })
})
