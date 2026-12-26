import { describe, expect, it } from 'vitest'
import type { Asset, AssetDetails, NewAsset } from './types'
import { assetEditSchema, assetSchema } from './schemas'

const valid = { symbol: 'BTC', name: 'Биткоин', decimals: '8' }

function messages(input: unknown, schema = assetSchema) {
    const result = schema.safeParse(input)

    return result.success ? [] : result.error.issues.map((issue) => issue.message)
}

describe('assetSchema', () => {
    it('returns NewAsset with numeric decimals and preserves Cyrillic name', () => {
        const value: NewAsset = assetSchema.parse(valid)

        expect(value).toEqual({ symbol: 'BTC', name: 'Биткоин', decimals: 8 })
        expect(typeof value.decimals).toBe('number')
    })

    it.each(['A', '0', 'BTC', 'USDT', 'A1'.repeat(8)])('accepts valid symbol %s', (symbol) => {
        expect(assetSchema.safeParse({ ...valid, symbol }).success).toBe(true)
    })

    it.each(['', 'btc', 'BTC-1', 'БТК', 'BTC USDT', 'BTC\n', ' BTC', 'BTC ', 'A1'.repeat(8) + 'A'])(
        'rejects invalid symbol %j',
        (symbol) => {
            expect(messages({ ...valid, symbol })).toContain(
                'Код актива: от 1 до 16 заглавных латинских букв и цифр.',
            )
        },
    )

    it('counts name length in code points, not UTF-8 bytes', () => {
        const cyrillic64 = 'Я'.repeat(64)
        const cyrillic65 = 'Я'.repeat(65)

        expect(new TextEncoder().encode(cyrillic64).length).toBeGreaterThan(64)
        expect(assetSchema.safeParse({ ...valid, name: cyrillic64 }).success).toBe(true)
        expect(messages({ ...valid, name: cyrillic65 })).toContain(
            'Название актива не должно превышать 64 символа.',
        )
    })

    it.each(['🔒'.repeat(64), 'a', '  Актив  '])('accepts valid name %#', (name) => {
        expect(assetSchema.safeParse({ ...valid, name }).success).toBe(true)
    })

    it.each(['', '   '])('requires a non-empty name', (name) => {
        expect(messages({ ...valid, name })).toContain('Укажите название актива.')
    })

    it.each(['Имя\u0000', 'Имя\n', 'Имя\u007f', 'Имя\u0085'])(
        'rejects name with control characters %j',
        (name) => {
            expect(messages({ ...valid, name })).toContain(
                'Название актива содержит недопустимые символы.',
            )
        },
    )

    it.each([
        ['0', 0],
        ['1', 1],
        ['8', 8],
        ['20', 20],
        [' 8 ', 8],
    ])('accepts decimals %j as %i', (decimals, expected) => {
        const value = assetSchema.parse({ ...valid, decimals })

        expect(value.decimals).toBe(expected)
    })

    it.each(['', ' ', '\t'])('requires decimals and does not treat empty as zero', (decimals) => {
        expect(messages({ ...valid, decimals })).toContain('Укажите точность актива.')
    })

    it.each(['-1', '1.5', '8.0', '1e1', '2E0', '+1', '0x10', '1 0', 'abc', '٨'])(
        'rejects invalid decimals %j',
        (decimals) => {
            expect(messages({ ...valid, decimals })).toContain(
                'Точность должна быть целым числом от 0 до 20.',
            )
        },
    )

    it.each(['21', '100', '999999999999999999999999'])(
        'rejects out-of-range decimals %s',
        (decimals) => {
            expect(messages({ ...valid, decimals })).toContain('Точность должна быть от 0 до 20.')
        },
    )

    it('strips unknown fields and requires all three fields', () => {
        expect(assetSchema.safeParse({ ...valid, extra: 'ignored' }).success).toBe(true)
        expect(assetSchema.safeParse({ symbol: 'BTC', name: 'Биткоин' }).success).toBe(false)
    })
})

describe('types', () => {
    it('exports AssetDetails from generated schemas', () => {
        const details: AssetDetails = { name: 'Биткоин', decimals: 8 }

        expect(details).toEqual({ name: 'Биткоин', decimals: 8 })
    })
})

describe('assetEditSchema', () => {
    const asset: Asset = { id: '1', symbol: 'BTC', name: 'Биткоин', decimals: 8 }

    it('reuses the same rules and keeps the symbol from the current asset', () => {
        const value = assetEditSchema(asset).parse({
            symbol: 'ETH',
            name: 'Биткоин (сеть)',
            decimals: '8',
        })

        expect(value).toEqual({ symbol: 'BTC', name: 'Биткоин (сеть)', decimals: 8 })
    })

    it('fills the immutable symbol when the edit form omits it', () => {
        const value = assetEditSchema(asset).parse({ name: 'Биткоин 2', decimals: '6' })

        expect(value).toEqual({ symbol: 'BTC', name: 'Биткоин 2', decimals: 6 })
    })

    it('applies name and decimals validation to edits', () => {
        expect(assetEditSchema(asset).safeParse({ name: '', decimals: '8' }).success).toBe(false)
        expect(assetEditSchema(asset).safeParse({ name: 'Имя', decimals: '1e1' }).success).toBe(
            false,
        )
        expect(assetEditSchema(asset).safeParse({ name: 'Имя', decimals: '20' }).success).toBe(true)
    })

    it.each(['legacy', '', 'btc!', null, 123])(
        'replaces an invalid readonly symbol %j from the form with the current asset symbol',
        (symbol) => {
            const legacyAsset: Asset = {
                id: '2',
                symbol: 'legacy',
                name: 'Старый актив',
                decimals: 2,
            }
            const result = assetEditSchema(legacyAsset).safeParse({
                symbol,
                name: 'Обновлённый актив',
                decimals: '4',
            })

            expect(result.success).toBe(true)
            expect(result.success && result.data).toEqual({
                symbol: 'legacy',
                name: 'Обновлённый актив',
                decimals: 4,
            })
        },
    )
})
