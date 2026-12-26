import { z } from 'zod'
import type { Asset } from './types'

const MAX_DECIMAL_DIGITS = 20
const DECIMAL_SCALE_FACTOR = 10n ** 20n
const decimalPattern = /^\d{1,20}(?:\.\d{1,20})?$/
const nonzeroDigitPattern = /[1-9]/

const BASE_ID_ERROR = 'Выберите базовый актив из справочника.'
const QUOTE_ID_ERROR = 'Выберите котируемый актив из справочника.'
const SAME_PAIR_ERROR = 'Базовый и котируемый активы должны различаться.'
const STEP_PRECISION_ERROR = 'Шаг количества превышает точность базового актива.'
const COST_PRECISION_ERROR = 'Стоимость шага по цене тика превышает точность котируемого актива.'
const MIN_MULTIPLE_ERROR = 'Минимальный объём должен быть кратен шагу количества.'

function isPositiveDecimal(value: string) {
    return decimalPattern.test(value) && nonzeroDigitPattern.test(value)
}

// Строку NUMERIC(40,20) переводим в целое с масштабом 20, чтобы проверять кратность без Number.
function toScaled(value: string) {
    const dot = value.indexOf('.')
    const integer = dot === -1 ? value : value.slice(0, dot)
    const fraction = dot === -1 ? '' : value.slice(dot + 1)
    const scaledFraction = BigInt(fraction.padEnd(MAX_DECIMAL_DIGITS, '0'))
    return BigInt(integer) * DECIMAL_SCALE_FACTOR + scaledFraction
}

// Точность из каталога может оказаться некорректной, тогда не вводим дополнительных ограничений.
function usableDecimals(decimals: number) {
    const valid = Number.isInteger(decimals) && decimals >= 0 && decimals <= MAX_DECIMAL_DIGITS
    return valid ? decimals : MAX_DECIMAL_DIGITS
}

function isMultipleOfUnit(raw: bigint, decimals: number, scale: number) {
    const unitDigits = scale - usableDecimals(decimals)
    return raw % 10n ** BigInt(unitDigits) === 0n
}

function decimalField(typeMessage: string, formatMessage: string) {
    return z
        .string(typeMessage)
        .trim()
        .transform((value) => value.replace(',', '.'))
        .refine(isPositiveDecimal, formatMessage)
}

export function createMarketSchema(assets: readonly Asset[]) {
    const assetsById = new Map(assets.map((asset) => [asset.id, asset]))
    const assetIds = new Set(assetsById.keys())

    const assetIdField = (errorMessage: string) =>
        z
            .string(errorMessage)
            .trim()
            .refine((value) => assetIds.has(value), errorMessage)

    return z
        .object({
            base_asset_id: assetIdField(BASE_ID_ERROR),
            quote_asset_id: assetIdField(QUOTE_ID_ERROR),
            tick_size: decimalField(
                'Укажите шаг цены.',
                'Шаг цены должен быть положительным десятичным числом.',
            ),
            quantity_step: decimalField(
                'Укажите шаг количества.',
                'Шаг количества должен быть положительным десятичным числом.',
            ),
            min_quantity: decimalField(
                'Укажите минимальный объём.',
                'Минимальный объём должен быть положительным десятичным числом.',
            ),
        })
        .superRefine((value, ctx) => {
            if (value.base_asset_id === value.quote_asset_id) {
                ctx.addIssue({
                    code: 'custom',
                    path: ['quote_asset_id'],
                    message: SAME_PAIR_ERROR,
                })
                return
            }

            const base = assetsById.get(value.base_asset_id)
            const quote = assetsById.get(value.quote_asset_id)
            const valuesValid =
                isPositiveDecimal(value.tick_size) &&
                isPositiveDecimal(value.quantity_step) &&
                isPositiveDecimal(value.min_quantity)
            if (base === undefined || quote === undefined || !valuesValid) {
                return
            }

            const tick = toScaled(value.tick_size)
            const step = toScaled(value.quantity_step)
            const min = toScaled(value.min_quantity)

            if (!isMultipleOfUnit(step, base.decimals, MAX_DECIMAL_DIGITS)) {
                ctx.addIssue({
                    code: 'custom',
                    path: ['quantity_step'],
                    message: STEP_PRECISION_ERROR,
                })
            }

            const cost = tick * step
            if (!isMultipleOfUnit(cost, quote.decimals, MAX_DECIMAL_DIGITS * 2)) {
                ctx.addIssue({
                    code: 'custom',
                    path: ['tick_size'],
                    message: COST_PRECISION_ERROR,
                })
            }

            if (min % step !== 0n) {
                ctx.addIssue({
                    code: 'custom',
                    path: ['min_quantity'],
                    message: MIN_MULTIPLE_ERROR,
                })
            }
        })
}
