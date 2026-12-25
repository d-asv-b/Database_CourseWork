import { skipToken, useQuery } from '@tanstack/react-query'
import { useAuth } from '@/features/auth/session/useAuth'

export const ordersKeys = {
    all: ['orders'] as const,
    list: (before?: string) => [...ordersKeys.all, 'list', before] as const,
    detail: (id: string) => [...ordersKeys.all, 'detail', id] as const,
}

export function useOrders(before?: string) {
    const { request } = useAuth()

    return useQuery({
        queryKey: ordersKeys.list(before),
        queryFn: request
            ? ({ signal }) => request('GET', '/orders', { query: { before }, signal })
            : skipToken,
    })
}

export function useOrder(id: string) {
    const { request } = useAuth()

    return useQuery({
        queryKey: ordersKeys.detail(id),
        queryFn: request
            ? ({ signal }) => request('GET', '/orders/{id}', { path: { id }, signal })
            : skipToken,
    })
}
