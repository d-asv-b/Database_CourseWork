import type { components } from '@/shared/api/generated'

export type Asset = components['schemas']['Asset']
export type Market = components['schemas']['Market']
export type TradingParameters = components['schemas']['TradingParameters']
export type NewMarket = components['schemas']['NewMarket']

export type MarketCommand =
    | { kind: 'create'; values: NewMarket }
    | { kind: 'parameters'; market: Market; values: TradingParameters }
    | { kind: 'status'; market: Market; status: Market['status'] }
