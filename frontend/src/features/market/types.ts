import type { components } from '@/shared/api/generated'

export interface MarketPair {
    market: components['schemas']['Market']
    baseName: string
    quoteName: string
    base: string
    quote: string
}
