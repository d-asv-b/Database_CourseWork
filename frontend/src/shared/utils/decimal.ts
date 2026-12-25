import Decimal from 'decimal.js'

// Произведение двух NUMERIC(40,20) может содержать до 80 значащих цифр.
const Amount = Decimal.clone({ precision: 80 })

export function orderCost(price: string, quantity: string) {
    return new Amount(price).times(quantity).toFixed()
}

export function formatDecimal(value: string | null | undefined) {
    return value == null ? '—' : new Amount(value).toFixed()
}
