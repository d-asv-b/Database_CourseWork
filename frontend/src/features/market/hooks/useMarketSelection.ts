import { useSearchParams } from 'react-router'
import { useAssets, useMarkets } from './queries'

export function useMarketSelection() {
    const assets = useAssets()
    const markets = useMarkets()
    const [params, setParams] = useSearchParams()

    if (assets.isError || markets.isError) {
        function retry() {
            void assets.refetch()
            void markets.refetch()
        }

        return { status: 'error', retry } as const
    }

    if (assets.isPending || markets.isPending) {
        return { status: 'pending' } as const
    }

    const symbols = new Map(assets.data.map((asset) => [asset.id, asset.symbol]))
    const pairs = markets.data.flatMap((market) => {
        const base = symbols.get(market.base_asset_id)
        const quote = symbols.get(market.quote_asset_id)

        return base && quote ? [{ market, base, quote }] : []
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

    return { status: 'ready', pairs, selected, selectMarket } as const
}
