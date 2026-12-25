import { useState } from 'react'
import { useMutation, useMutationState, useQueryClient } from '@tanstack/react-query'
import { accountsKeys } from '@/features/accounts/hooks/queries'
import { useAuth } from '@/features/auth/session/useAuth'
import { marketKeys } from '@/features/market/hooks/queries'
import { cancelOrderError } from '../errors'
import { ordersKeys } from './queries'
import type { Order, OrderList } from '../types'

export interface CancelFeedback {
    id: string
    kind: 'success' | 'error'
    message: string
}

const mutationKey = ['orders', 'cancel'] as const

function replaceOrder(
    page: OrderList | undefined,
    id: string,
    canceled: Order,
): OrderList | undefined {
    if (!page || !Array.isArray(page.items)) {
        return page
    }
    let found = false
    const items = page.items.map((item) => {
        if (item.id !== id) {
            return item
        }
        found = true
        return canceled
    })
    return found ? { ...page, items } : page
}

function withoutOrder(page: OrderList | undefined, id: string): OrderList | undefined {
    if (!page || !Array.isArray(page.items)) {
        return page
    }
    const items = page.items.filter((item) => item.id !== id)
    return items.length === page.items.length ? page : { ...page, items }
}

function ignoreCacheError(update: () => void) {
    try {
        update()
    } catch {
        // A malformed cached page must not prevent the remaining cache updates and refresh.
    }
}

export function useCancelOrder() {
    const { request } = useAuth()
    const cache = useQueryClient()
    const pending = useMutationState({
        filters: { mutationKey, status: 'pending' },
        select: (mutation) => (mutation.state.variables as Order).id,
    })
    const [feedback, setFeedback] = useState<CancelFeedback | null>(null)

    const mutation = useMutation({
        mutationKey,
        networkMode: 'always',
        retry: false,
        mutationFn: async (order: Order) => {
            if (!request) {
                throw new Error('Нет активной сессии')
            }

            return request('DELETE', '/orders/{id}', { path: { id: order.id } })
        },
        onSuccess: async (canceled, order) => {
            try {
                await cache.cancelQueries({ queryKey: ordersKeys.all })
            } catch {
                // Cancelling in-flight reads must not block applying the DELETE response.
            }
            ignoreCacheError(() => {
                cache.setQueryData<Order>(ordersKeys.detail(order.id), canceled)
            })
            ignoreCacheError(() => {
                cache.setQueriesData<OrderList>({ queryKey: ordersKeys.listAll }, (page) =>
                    replaceOrder(page, order.id, canceled),
                )
            })
            ignoreCacheError(() => {
                cache.setQueriesData<OrderList>({ queryKey: ordersKeys.openAll }, (page) =>
                    withoutOrder(page, order.id),
                )
            })
            setFeedback({
                id: order.id,
                kind: 'success',
                message: `Ордер №${order.id} отменён`,
            })
        },
        onError: (error, order) => {
            setFeedback({
                id: order.id,
                kind: 'error',
                message: cancelOrderError(error),
            })
        },
        onSettled: async (_, __, order) => {
            const keys = [
                ordersKeys.all,
                accountsKeys.all,
                marketKeys.orderBook(order.market_id),
                marketKeys.recentTrades(order.market_id),
                marketKeys.marketCandles(order.market_id),
            ]
            await Promise.allSettled(keys.map((queryKey) => cache.invalidateQueries({ queryKey })))
        },
    })

    function cancel(order: Order) {
        if (
            !request ||
            cache.isMutating({
                mutationKey,
                predicate: (entry) => (entry.state.variables as Order).id === order.id,
            })
        ) {
            return
        }
        setFeedback(null)
        mutation.mutate(order)
    }

    return {
        cancel,
        pendingIds: new Set(pending),
        feedback,
        clearFeedback: () => setFeedback(null),
    }
}
