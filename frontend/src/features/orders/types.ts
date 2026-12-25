import type { components } from '@/shared/api/generated'

export type Order = components['schemas']['Order']
export type OrderStatus = Order['status']
export type OrderList = {
    items: Order[]
    next_before: string | null
}
