import { describe, expect, it } from 'vitest'
import { createTransferSchema } from './schemas'

const deposit = createTransferSchema('DEPOSIT')
const withdraw = (available?: string) => createTransferSchema('WITHDRAW', available)
const depositWith = (decimals?: number) => createTransferSchema('DEPOSIT', undefined, decimals)
const withdrawWith = (available: string | undefined, decimals?: number) =>
    createTransferSchema('WITHDRAW', available, decimals)

describe('createTransferSchema', () => {
    it.each([
        { asset_id: '1', amount: '10' },
        { asset_id: '9223372036854775807', amount: '0.00000000000000000001' },
        { asset_id: '42', amount: '12345678901234567890.12345678901234567890' },
    ])('accepts API values without changing types %j', (value) => {
        const parsed = deposit.parse(value)
        expect(parsed).toEqual(value)
        expect(typeof parsed.asset_id).toBe('string')
        expect(typeof parsed.amount).toBe('string')
    })

    it('normalizes a decimal comma while keeping string values', () => {
        const parsed = deposit.parse({ asset_id: ' 7 ', amount: ' 10,5 ' })
        expect(parsed).toEqual({ asset_id: '7', amount: '10.5' })
    })

    it.each([
        '',
        '0',
        '00',
        '-1',
        '1.5',
        'abc',
        '01',
        '9223372036854775808',
        '99999999999999999999',
    ])('rejects invalid asset id %j', (asset_id) => {
        expect(deposit.safeParse({ asset_id, amount: '1' }).success).toBe(false)
    })

    it.each([
        '',
        '0',
        '0.00000000000000000000',
        '-1',
        '+1',
        '1e2',
        '.5',
        '1.',
        '1.2.3',
        '123456789012345678901',
        '0.123456789012345678901',
        '10 5',
        'abc',
    ])('rejects invalid amount %j', (amount) => {
        expect(deposit.safeParse({ asset_id: '1', amount }).success).toBe(false)
    })

    it('accepts an exact amount equal to the available balance for withdraw', () => {
        const value = { asset_id: '1', amount: '0.30000000000000000001' }
        expect(withdraw('0.30000000000000000001').safeParse(value).success).toBe(true)
        expect(withdraw('10').safeParse({ asset_id: '1', amount: '10.000' }).success).toBe(true)
    })

    it('compares withdraw amounts with decimal.js instead of floating point', () => {
        const exceedsBeyondFloat = withdraw('0.30000000000000000001').safeParse({
            asset_id: '1',
            amount: '0.30000000000000000002',
        })
        expect(exceedsBeyondFloat.success).toBe(false)
        expect(exceedsBeyondFloat.error?.issues[0]?.message).toBe(
            'Сумма превышает доступный остаток',
        )
    })

    it.each([undefined, '', '   ', 'not-a-number', 'NaN', 'Infinity'])(
        'requires a usable available balance for withdraw (case %j)',
        (available) => {
            expect(withdraw(available).safeParse({ asset_id: '1', amount: '1' }).success).toBe(
                false,
            )
        },
    )

    it('rejects a withdraw above the available balance', () => {
        const parsed = withdraw('5.5').safeParse({
            asset_id: '1',
            amount: '5.50000000000000000001',
        })
        expect(parsed.success).toBe(false)
    })

    it.each(['', '   ', 'abc', '1e2', '-1', '0'])(
        'rejects an invalid withdraw amount %j without throwing when available is valid',
        (amount) => {
            const parsed = withdraw('10').safeParse({ asset_id: '1', amount })
            expect(parsed.success).toBe(false)
            expect(parsed.error?.issues.every((issue) => issue.path[0] === 'amount')).toBe(true)
        },
    )

    it('ignores available for deposits', () => {
        expect(deposit.safeParse({ asset_id: '1', amount: '1000000' }).success).toBe(true)
        expect(withdraw('0').safeParse({ asset_id: '1', amount: '0.1' }).success).toBe(false)
    })

    it.each([
        { decimals: 0, accepted: ['10', '10.0', '10,0'], rejected: ['10.5', '0.1'] },
        {
            decimals: 2,
            accepted: ['10', '1.23', '1,23', '1.2300000', '0.10'],
            rejected: ['1.234', '0.001', '1.2300001'],
        },
        {
            decimals: 6,
            accepted: ['1.123456', '0.000001', '1,123456', '1000000'],
            rejected: ['1.1234567', '0.0000001', '0.0000005'],
        },
        {
            decimals: 20,
            accepted: [
                '0.00000000000000000001',
                '12345678901234567890.12345678901234567890',
                '12345678901234567890.1234567890123456789',
            ],
            rejected: ['0.000000000000000000001'],
        },
    ])(
        'enforces the asset precision of $decimals decimal places',
        ({ decimals, accepted, rejected }) => {
            for (const amount of accepted) {
                const parsed = depositWith(decimals).safeParse({ asset_id: '1', amount })
                expect(parsed.success, `accepted ${amount}`).toBe(true)
                expect(typeof parsed.data?.amount, `string ${amount}`).toBe('string')
            }

            for (const amount of rejected) {
                const parsed = depositWith(decimals).safeParse({ asset_id: '1', amount })
                expect(parsed.success, `rejected ${amount}`).toBe(false)
                expect(parsed.error?.issues[0]?.path, `path ${amount}`).toEqual(['amount'])
            }
        },
    )

    it.each([undefined, 20])('keeps the general 20 + 20 precision for decimals %j', (decimals) => {
        const schema = depositWith(decimals)
        expect(
            schema.safeParse({
                asset_id: '9223372036854775807',
                amount: '12345678901234567890.12345678901234567890',
            }).success,
        ).toBe(true)
        expect(schema.safeParse({ asset_id: '1', amount: '0.00000000000000000001' }).success).toBe(
            true,
        )
        expect(schema.safeParse({ asset_id: '1', amount: '0.000000000000000000001' }).success).toBe(
            false,
        )
    })

    it('accepts trailing zeros beyond the asset precision', () => {
        expect(depositWith(2).safeParse({ asset_id: '1', amount: '1.2300000' }).success).toBe(true)
        expect(
            depositWith(19).safeParse({
                asset_id: '1',
                amount: '12345678901234567890.12345678901234567890',
            }).success,
        ).toBe(true)
    })

    it('reports the asset precision in Russian for both directions', () => {
        for (const schema of [depositWith(6), withdrawWith('1000', 6)]) {
            const parsed = schema.safeParse({ asset_id: '1', amount: '1.1234567' })
            expect(parsed.success).toBe(false)
            expect(parsed.error?.issues).toHaveLength(1)
            expect(parsed.error?.issues[0]?.message).toBe(
                'Сумма должна иметь не более 6 знаков после запятой',
            )
        }

        const zeroPrecision = depositWith(0).safeParse({ asset_id: '1', amount: '0.5' })
        expect(zeroPrecision.error?.issues[0]?.message).toBe(
            'Сумма должна иметь не более 0 знаков после запятой',
        )
    })

    it('rejects an amount with too many decimals for withdraw even within the balance', () => {
        expect(
            withdrawWith('1000', 6).safeParse({ asset_id: '1', amount: '1.1234567' }).success,
        ).toBe(false)
        expect(
            withdrawWith('1000', 6).safeParse({ asset_id: '1', amount: '1.123456' }).success,
        ).toBe(true)
        expect(
            withdrawWith('1.123456', 6).safeParse({ asset_id: '1', amount: '1.123456' }).success,
        ).toBe(true)
    })

    it.each(['', '   ', 'abc', '1e2', '-1', '0', '1.', '.5', '1,2,3'])(
        'guards invalid input %j when asset precision is known',
        (amount) => {
            for (const schema of [depositWith(2), withdrawWith('10', 2)]) {
                const parsed = schema.safeParse({ asset_id: '1', amount })
                expect(parsed.success).toBe(false)
                expect(parsed.error?.issues.every((issue) => issue.path[0] === 'amount')).toBe(true)
            }
        },
    )

    it.each([-1, 1.5, Number.NaN, Number.POSITIVE_INFINITY])(
        'falls back to the general precision for an unusable decimals value %j',
        (decimals) => {
            const schema = createTransferSchema('DEPOSIT', undefined, decimals)
            expect(
                schema.safeParse({ asset_id: '1', amount: '0.00000000000000000001' }).success,
            ).toBe(true)
            expect(
                schema.safeParse({ asset_id: '1', amount: '0.000000000000000000001' }).success,
            ).toBe(false)
        },
    )
})
