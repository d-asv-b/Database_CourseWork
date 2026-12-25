import { skipToken, useQuery } from '@tanstack/react-query'
import { useAuth } from '@/features/auth/session/useAuth'
import type { Order, OrderList, OrderStatus } from '../types'

const root = ['orders'] as const
const pollInterval = 3000

export const ordersKeys = {
    all: root,
    listAll: [...root, 'list'] as const,
    list: (before?: string) => [...root, 'list', before] as const,
    open: (before?: string) => [...root, 'open', before] as const,
    openAll: [...root, 'open'] as const,
    detail: (id: string) => [...root, 'detail', id] as const,
}

function isOpenOrder(order: Order) {
    return order.status === 'OPEN' || order.status === 'PARTIALLY_FILLED'
}

function isFinalOrderStatus(status: OrderStatus) {
    return status === 'FILLED' || status === 'CANCELED' || status === 'REJECTED'
}

function openOrdersPage(page: OrderList): OrderList {
    return { ...page, items: page.items.filter(isOpenOrder) }
}

export function useOrders(before?: string, openOnly = false) {
    const { request } = useAuth()

    return useQuery({
        queryKey: openOnly ? ordersKeys.open(before) : ordersKeys.list(before),
        refetchInterval: openOnly ? pollInterval : false,
        refetchOnMount: 'always',
        queryFn: request
            ? async ({ signal }) => {
                  const page = await request('GET', '/orders', {
                      query: openOnly ? { before, open_only: true } : { before },
                      signal,
                  })

                  return openOnly ? openOrdersPage(page) : page
              }
            : skipToken,
    })
}

export function useOpenOrders(before?: string) {
    return useOrders(before, true)
}

export function useOrder(id: string) {
    const { request } = useAuth()

    return useQuery<Order>({
        queryKey: ordersKeys.detail(id),
        refetchInterval: (query) => {
            const status = query.state.data?.status

            return status && isFinalOrderStatus(status) ? false : pollInterval
        },
        queryFn: request
            ? ({ signal }) => request('GET', '/orders/{id}', { path: { id }, signal })
            : skipToken,
    })
}
