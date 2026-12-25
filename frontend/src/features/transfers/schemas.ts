import Decimal from 'decimal.js'
import { z } from 'zod'
import type { TransferMode } from './types'

const maxInt64 = 9223372036854775807n
const assetIdPattern = /^[1-9][0-9]{0,18}$/
const amountPattern = /^[0-9]{1,20}(?:[.,][0-9]{1,20})?$/
// Общая точность, пока метаданные актива не загружены: до 20 знаков в целой и дробной части.
const defaultDecimals = 20

function isAssetId(value: string) {
    return assetIdPattern.test(value) && BigInt(value) <= maxInt64
}

function isPositiveAmount(value: string) {
    return amountPattern.test(value) && /[1-9]/.test(value)
}

// Метаданные приходят извне, поэтому нечисловую точность считаем неизвестной и оставляем общую.
function amountPrecision(decimals?: number) {
    const isUsable = decimals !== undefined && Number.isInteger(decimals) && decimals >= 0
    return isUsable ? decimals : defaultDecimals
}

// decimal.js сравнивает знаки без двоичной арифметики, поэтому большие NUMERIC не теряют точность.
function exceedsPrecision(value: string, decimals: number) {
    try {
        const amount = new Decimal(value)
        return !amount.isFinite() || amount.decimalPlaces() > decimals
    } catch {
        return true
    }
}

function availableBalance(available?: string) {
    if (available === undefined || available.trim() === '') {
        return null
    }

    try {
        const balance = new Decimal(available.trim())
        return balance.isFinite() ? balance : null
    } catch {
        return null
    }
}

export function createTransferSchema(mode: TransferMode, available?: string, decimals?: number) {
    return z
        .object({
            asset_id: z
                .string()
                .trim()
                .min(1, 'Выберите актив')
                .refine(isAssetId, 'Выберите актив'),
            amount: z
                .string()
                .trim()
                .min(1, 'Введите сумму')
                .regex(amountPattern, 'Введите сумму числом')
                .refine(isPositiveAmount, 'Сумма должна быть больше нуля')
                // Запятая привычна в русском интерфейсе, но значение остаётся строкой API.
                .transform((value) => value.replace(',', '.')),
        })
        .superRefine((value, ctx) => {
            if (!isPositiveAmount(value.amount)) {
                return
            }

            const precision = amountPrecision(decimals)
            if (exceedsPrecision(value.amount, precision)) {
                ctx.addIssue({
                    code: 'custom',
                    path: ['amount'],
                    message: `Сумма должна иметь не более ${precision} знаков после запятой`,
                })
                return
            }

            if (mode !== 'WITHDRAW') {
                return
            }

            const balance = availableBalance(available)
            if (!balance) {
                ctx.addIssue({
                    code: 'custom',
                    path: ['amount'],
                    message: 'Нет доступного остатка для вывода',
                })
                return
            }

            if (new Decimal(value.amount).gt(balance)) {
                ctx.addIssue({
                    code: 'custom',
                    path: ['amount'],
                    message: 'Сумма превышает доступный остаток',
                })
            }
        })
}
