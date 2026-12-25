import { useSearchParams } from 'react-router'
import { useAssets, useMarkets } from './queries'

export function useMarketSelection() {
    const assets = useAssets()
    const markets = useMarkets()
    const [params, setParams] = useSearchParams()

    const missingAssets = assets.isError && !assets.data
    const missingMarkets = markets.isError && !markets.data

    if (missingAssets || missingMarkets) {
        function retry() {
            void assets.refetch()
            void markets.refetch()
        }

        return { status: 'error', retry } as const
    }

    if (!assets.data || !markets.data) {
        return { status: 'pending' } as const
    }

    const byId = new Map(assets.data.map((asset) => [asset.id, asset]))
    const pairs = markets.data.flatMap((market) => {
        const base = byId.get(market.base_asset_id)
        const quote = byId.get(market.quote_asset_id)

        if (!base || !quote) {
            return []
        }

        return [
            {
                market,
                base: base.symbol,
                quote: quote.symbol,
                baseName: base.name,
                quoteName: quote.name,
                quoteDecimals: quote.decimals,
            },
        ]
    })

    const fallback = pairs.find((pair) => pair.market.status === 'ACTIVE') ?? pairs[0]

    if (!fallback) {
        return { status: 'empty' } as const
    }

    function withMarket(id: string) {
        const next = new URLSearchParams(params)
        next.set('market', id)

        return next
    }

    const selected = pairs.find((pair) => pair.market.id === params.get('market'))

    if (!selected) {
        return { status: 'redirect', search: withMarket(fallback.market.id).toString() } as const
    }

    function selectMarket(id: string) {
        setParams(withMarket(id))
    }

    return { status: 'ready', pairs, selected, selectMarket, stale: markets.isError } as const
}
