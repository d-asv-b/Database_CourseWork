import { expect, it } from 'vitest'
import { orderSchema, orderBody, limitCost } from './schemas'

const market = {
    id: '42',
    base_asset_id: '1',
    quote_asset_id: '2',
    status: 'ACTIVE',
    tick_size: '0.05',
    quantity_step: '0.002',
    min_quantity: '0.004',
} as const
const schema = orderSchema(market, 6)
const draft = { price: '20,05', quantity: '0.004', budget: '1.000001' }

it.each([
    ['LIMIT', 'BUY', { price: '20.05' }],
    ['LIMIT', 'SELL', { price: '20.05' }],
    ['MARKET', 'BUY', { max_quote_amount: '1.000001' }],
    ['MARKET', 'SELL', {}],
] as const)('builds %s %s without hidden fields', (type, side, extra) => {
    const values = schema.parse({ ...draft, type, side })
    expect(orderBody('42', values, 'key')).toEqual({
        market_id: '42',
        side,
        order_type: type,
        quantity: '0.004',
        request_key: 'key',
        ...extra,
    })
})

it.each([
    { price: '0' },
    { price: '20.01' },
    { quantity: '0.002' },
    { quantity: '0.005' },
    { quantity: '-1' },
    { price: '1e2' },
    { quantity: '1.2.3' },
    { price: '100000000000000000000' },
])('rejects invalid limit input %j', (bad) => {
    expect(schema.safeParse({ ...draft, type: 'LIMIT', side: 'SELL', ...bad }).success).toBe(false)
})

it.each(['', '0', '-1', '0.0000001'])('rejects invalid market buy budget %s', (budget) => {
    expect(schema.safeParse({ ...draft, type: 'MARKET', side: 'BUY', budget }).success).toBe(false)
})

it('ignores hidden fields and computes exact preview amounts', () => {
    expect(
        schema.safeParse({
            type: 'MARKET',
            side: 'SELL',
            quantity: '0.004',
            price: 'bad',
            budget: '',
        }).success,
    ).toBe(true)
    expect(limitCost('20,05', '0.004')).toBe('0.0802')
    expect(limitCost('1.', '0.004')).toBeNull()
})

it('checks quote reserve overflow only for a limit buy', () => {
    const large = { ...draft, type: 'LIMIT', price: '10000000000000000000', quantity: '10' }

    expect(schema.safeParse({ ...large, side: 'BUY' }).success).toBe(false)
    expect(schema.safeParse({ ...large, side: 'SELL' }).success).toBe(true)
})
