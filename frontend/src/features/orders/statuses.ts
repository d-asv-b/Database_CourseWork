import type { Order, OrderStatus } from './types'

export const statuses: Record<OrderStatus, string> = {
    OPEN: 'Открыта',
    PARTIALLY_FILLED: 'Частично исполнена',
    FILLED: 'Исполнена',
    CANCELED: 'Отменена',
    REJECTED: 'Отклонена',
}

const orderStatuses: Record<OrderStatus, string> = {
    OPEN: 'Открыт',
    PARTIALLY_FILLED: 'Частично исполнен',
    FILLED: 'Исполнен',
    CANCELED: 'Отменён',
    REJECTED: 'Отклонён',
}

export function orderStatusLabel(order: Pick<Order, 'status' | 'matching_pending'>) {
    return order.matching_pending ? 'Обрабатывается' : orderStatuses[order.status]
}

export function canCancelOrder(order: Pick<Order, 'status' | 'matching_pending'>) {
    return (
        !order.matching_pending && (order.status === 'OPEN' || order.status === 'PARTIALLY_FILLED')
    )
}
