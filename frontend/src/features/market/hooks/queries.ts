import { skipToken, useQuery } from '@tanstack/react-query'
import { useAuth } from '@/features/auth/session/useAuth'
import type { Operation } from '@/shared/api/contract'

type CandleRange = Operation<'/markets/{id}/candles', 'GET'>['parameters']['query']

export const marketKeys = {
    all: ['market'] as const,
    assets: () => [...marketKeys.all, 'assets'] as const,
    markets: () => [...marketKeys.all, 'markets'] as const,
    orderBook: (id: string, depth = 10) => [...marketKeys.all, 'orderBook', id, depth] as const,
    recentTrades: (id: string, limit = 20) =>
        [...marketKeys.all, 'recentTrades', id, limit] as const,
    candles: (id: string, query: CandleRange) => [...marketKeys.all, 'candles', id, query] as const,
}

export function useAssets() {
    const { request } = useAuth()

    return useQuery({
        queryKey: marketKeys.assets(),
        queryFn: request ? ({ signal }) => request('GET', '/assets', { signal }) : skipToken,
    })
}

export function useMarkets() {
    const { request } = useAuth()

    return useQuery({
        queryKey: marketKeys.markets(),
        queryFn: request ? ({ signal }) => request('GET', '/markets', { signal }) : skipToken,
    })
}

export function useOrderBook(id: string, depth = 10) {
    const { request } = useAuth()

    return useQuery({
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
        queryKey: marketKeys.recentTrades(id, limit),
        queryFn: request
            ? ({ signal }) =>
                  request('GET', '/markets/{id}/trades', { path: { id }, query: { limit }, signal })
            : skipToken,
    })
}

export function useCandles(id: string, query: CandleRange) {
    const { request } = useAuth()

    return useQuery({
        queryKey: marketKeys.candles(id, query),
        queryFn: request
            ? ({ signal }) =>
                  request('GET', '/markets/{id}/candles', { path: { id }, query, signal })
            : skipToken,
    })
}
