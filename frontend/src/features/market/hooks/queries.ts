import { skipToken, useQuery } from '@tanstack/react-query'
import { useAuth } from '@/features/auth/session/useAuth'
import { candleRange, type Interval } from '../candles'

export const marketKeys = {
    all: ['market'] as const,
    assets: () => [...marketKeys.all, 'assets'] as const,
    markets: () => [...marketKeys.all, 'markets'] as const,
    orderBook: (id: string, depth?: number) =>
        depth === undefined
            ? ([...marketKeys.all, 'orderBook', id] as const)
            : ([...marketKeys.all, 'orderBook', id, depth] as const),
    recentTrades: (id: string, limit?: number) =>
        limit === undefined
            ? ([...marketKeys.all, 'recentTrades', id] as const)
            : ([...marketKeys.all, 'recentTrades', id, limit] as const),
    marketCandles: (id: string) => [...marketKeys.all, 'candles', id] as const,
    candles: (id: string, interval: Interval) =>
        [...marketKeys.marketCandles(id), interval] as const,
}

interface CatalogPage<T> {
    items: T[]
    next_after: string | null
}

async function loadCatalog<T>(loadPage: (after?: string) => Promise<CatalogPage<T>>) {
    const items: T[] = []
    let after: string | undefined

    do {
        const page = await loadPage(after)
        items.push(...page.items)
        after = page.next_after ?? undefined
    } while (after)

    return items
}

export function useAssets() {
    const { request } = useAuth()

    return useQuery({
        queryKey: marketKeys.assets(),
        queryFn: request
            ? ({ signal }) =>
                  loadCatalog((after) => request('GET', '/assets', { query: { after }, signal }))
            : skipToken,
    })
}

export function useMarkets() {
    const { request } = useAuth()

    return useQuery({
        queryKey: marketKeys.markets(),
        refetchInterval: 30_000,
        queryFn: request
            ? ({ signal }) =>
                  loadCatalog((after) => request('GET', '/markets', { query: { after }, signal }))
            : skipToken,
    })
}

const liveMarketInterval = 2000

export function useOrderBook(id: string, depth = 10) {
    const { request } = useAuth()

    return useQuery({
        refetchInterval: liveMarketInterval,
        queryKey: marketKeys.orderBook(id, depth),
        queryFn: request
            ? ({ signal }) =>
                  request('GET', '/markets/{id}/order-book', {
                      path: { id },
                      query: { depth },
                      signal,
                  })
            : skipToken,
    })
}

export function useRecentTrades(id: string, limit = 20) {
    const { request } = useAuth()

    return useQuery({
        refetchInterval: liveMarketInterval,
        queryKey: marketKeys.recentTrades(id, limit),
        queryFn: request
            ? ({ signal }) =>
                  request('GET', '/markets/{id}/trades', { path: { id }, query: { limit }, signal })
            : skipToken,
    })
}

export function useCandles(id: string, interval: Interval) {
    const { request } = useAuth()

    return useQuery({
        refetchInterval: 10_000,
        queryKey: marketKeys.candles(id, interval),
        queryFn: request
            ? ({ signal }) =>
                  request('GET', '/markets/{id}/candles', {
                      path: { id },
                      query: candleRange(interval),
                      signal,
                  })
            : skipToken,
    })
}
