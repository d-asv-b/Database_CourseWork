import { z } from 'zod'
import type { Asset, NewAsset } from './types'

const MAX_SYMBOL_LENGTH = 16
const MAX_NAME_LENGTH = 64
const SYMBOL_ERROR = 'Код актива: от 1 до 16 заглавных латинских букв и цифр.'
const allowedSymbolCharacter = /^[A-Z0-9]$/

function validSymbol(value: string) {
    const lengthOk = value.length >= 1 && value.length <= MAX_SYMBOL_LENGTH
    const charactersOk = Array.from(value).every((character) =>
        allowedSymbolCharacter.test(character),
    )

    return lengthOk && charactersOk
}

function nameError(value: string) {
    const length = Array.from(value).length
    if (length < 1) {
        return 'Укажите название актива.'
    }

    if (length > MAX_NAME_LENGTH) {
        return 'Название актива не должно превышать 64 символа.'
    }

    // Backend отклоняет управляющие знаки и суррогаты при подсчёте кодовых точек UTF-8.
    if (/[\p{Cc}\p{Cs}]/u.test(value)) {
        return 'Название актива содержит недопустимые символы.'
    }

    // Пробельное имя не проходит backend-проверку наличия содержательных символов.
    if (!/[^ ]/.test(value)) {
        return 'Укажите название актива.'
    }

    return null
}

const assetFields = {
    symbol: z.string().refine(validSymbol, SYMBOL_ERROR),
    name: z.string().superRefine((value, ctx) => {
        const message = nameError(value)
        if (message) {
            ctx.addIssue({ code: 'custom', message })
        }
    }),
    decimals: z
        .string()
        .trim()
        .min(1, 'Укажите точность актива.')
        .regex(/^[0-9]+$/, 'Точность должна быть целым числом от 0 до 20.')
        .transform((value) => Number(value))
        .refine(
            (value) => Number.isInteger(value) && value >= 0 && value <= 20,
            'Точность должна быть от 0 до 20.',
        ),
}

function toNewAsset({ symbol, name, decimals }: NewAsset): NewAsset {
    return { symbol, name, decimals }
}

export const assetSchema = z.object(assetFields).transform(toNewAsset)

export function assetEditSchema(current: Pick<Asset, 'symbol'>) {
    return z
        .object({
            ...assetFields,
            // Символ актива неизменяем: даже невалидное или подменённое поле формы заменяется значением из API.
            symbol: z
                .unknown()
                .optional()
                .transform(() => current.symbol),
        })
        .transform(toNewAsset)
}
