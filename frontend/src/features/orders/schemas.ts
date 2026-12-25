import Decimal from 'decimal.js'
import { z } from 'zod'
import type { components, operations } from '@/shared/api/generated'
import { orderCost, formatDecimal } from '@/shared/utils/decimal'

type Market = components['schemas']['Market']
export type OrderBody = operations['placeOrder']['requestBody']['content']['application/json']

const input = z
    .string()
    .trim()
    .transform((value) => value.replace(',', '.'))
const amount = input.pipe(
    z
        .string()
        .regex(/^\d{1,20}(?:\.\d{1,20})?$/, 'Введите десятичное число')
        .refine((value) => /[1-9]/.test(value), 'Значение должно быть больше нуля'),
)

export function limitCost(price: string, quantity: string) {
    const p = amount.safeParse(price)
    const q = amount.safeParse(quantity)

    return p.success && q.success ? orderCost(p.data, q.data) : null
}

export const fields = z.object({
    side: z.enum(['BUY', 'SELL']),
    type: z.enum(['LIMIT', 'MARKET']),
    price: input,
    quantity: input,
    budget: input,
})
export type OrderDraft = z.infer<typeof fields>

export function orderSchema(market: Market, quoteDecimals: number) {
    return fields.superRefine((draft, ctx) => {
        function check(field: 'price' | 'quantity' | 'budget', step?: string) {
            const parsed = amount.safeParse(draft[field])

            function fail(message: string) {
                ctx.addIssue({ code: 'custom', path: [field], message })
            }

            if (!parsed.success) {
                fail(parsed.error.issues[0]?.message ?? 'Проверьте значение')
                return
            }

            const value = new Decimal(parsed.data)

            if (field === 'quantity' && value.lt(market.min_quantity)) {
                fail(`Минимум: ${formatDecimal(market.min_quantity)}`)
            } else if (step && !value.mod(step).isZero()) {
                fail(`Допустимый шаг: ${formatDecimal(step)}`)
            } else if (field === 'budget' && value.decimalPlaces() > quoteDecimals) {
                fail(`Знаков после запятой: не более ${quoteDecimals}`)
            }
        }

        check('quantity', market.quantity_step)

        if (draft.type === 'LIMIT') {
            check('price', market.tick_size)

            const cost = draft.side === 'BUY' ? limitCost(draft.price, draft.quantity) : null

            if (cost && new Decimal(cost).gte('1e20')) {
                ctx.addIssue({
                    code: 'custom',
                    path: ['quantity'],
                    message: 'Слишком большая стоимость заявки',
                })
            }
        } else if (draft.side === 'BUY') {
            check('budget')
        }
    })
}

export function orderBody(marketId: string, draft: OrderDraft, key: string): OrderBody {
    const body: OrderBody = {
        market_id: marketId,
        side: draft.side,
        order_type: draft.type,
        quantity: draft.quantity,
        request_key: key,
    }

    if (draft.type === 'LIMIT') {
        body.price = draft.price
    } else if (draft.side === 'BUY') {
        body.max_quote_amount = draft.budget
    }

    return body
}
