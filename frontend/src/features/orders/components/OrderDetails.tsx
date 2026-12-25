import type { ReactNode } from 'react'
import { X } from 'lucide-react'
import { Badge } from '@/shared/ui/badge'
import { Button } from '@/shared/ui/button'
import type { MarketPair } from '@/features/market/types'
import { useOrder } from '../hooks/queries'
import {
    formatOrderAmount,
    formatOrderTime,
    orderPairLabel,
    orderQuantities,
    sideLabel,
    typeLabel,
} from '../display'
import { canCancelOrder, orderStatusLabel } from '../statuses'
import type { Order } from '../types'

interface OrderDetailsProps {
    id: string
    pairs: MarketPair[]
    onClose: () => void
    onCancel: (order: Order) => void
    pendingIds: ReadonlySet<string>
}

function Detail({ label, children }: { label: string; children: ReactNode }) {
    return (
        <div className="min-w-0">
            <dt className="text-xs text-muted-foreground">{label}</dt>
            <dd className="font-mono wrap-anywhere">{children}</dd>
        </div>
    )
}

export function OrderDetails({ id, pairs, onClose, onCancel, pendingIds }: OrderDetailsProps) {
    const query = useOrder(id)
    const order = query.data
    const amounts = order ? orderQuantities(order) : null

    return (
        <section
            aria-label={`Детали ордера №${id}`}
            className="border bg-background/50 p-3 text-xs"
        >
            <div className="flex flex-wrap items-center gap-2">
                <h3 className="mr-auto text-sm font-medium">Ордер №{id}</h3>
                <Button
                    size="icon-xs"
                    variant="ghost"
                    className="text-muted-foreground"
                    aria-label="Закрыть"
                    title="Закрыть"
                    onClick={onClose}
                >
                    <X aria-hidden />
                </Button>
            </div>
            {query.isPending && (
                <p role="status" className="py-2 text-muted-foreground">
                    Загрузка деталей…
                </p>
            )}
            {query.isError && !order && (
                <div role="alert" className="flex flex-wrap items-center gap-2 py-2 text-warning">
                    Не удалось загрузить детали ордера
                    <Button size="sm" variant="outline" onClick={() => void query.refetch()}>
                        Повторить
                    </Button>
                </div>
            )}
            {order && amounts && (
                <>
                    {query.isError && (
                        <p role="alert" className="text-warning">
                            Не удалось обновить детали ордера
                        </p>
                    )}
                    <dl className="mt-2 grid grid-cols-2 gap-x-4 gap-y-2 sm:grid-cols-4">
                        <Detail label="Пара">{orderPairLabel(pairs, order.market_id)}</Detail>
                        <Detail label="Статус">
                            <Badge variant="outline">{orderStatusLabel(order)}</Badge>
                        </Detail>
                        <Detail label="Сторона">{sideLabel(order.side)}</Detail>
                        <Detail label="Тип">{typeLabel(order.order_type)}</Detail>
                        <Detail label="Цена">{formatOrderAmount(order.price)}</Detail>
                        <Detail label="Количество">{amounts.quantity}</Detail>
                        <Detail label="Исполнено">{amounts.filled}</Detail>
                        <Detail label="Остаток">{amounts.remaining}</Detail>
                        <Detail label="Создан">
                            <time dateTime={order.created_at}>
                                {formatOrderTime(order.created_at)}
                            </time>
                        </Detail>
                        {order.updated_at && (
                            <Detail label="Обновлён">
                                <time dateTime={order.updated_at}>
                                    {formatOrderTime(order.updated_at)}
                                </time>
                            </Detail>
                        )}
                    </dl>
                    {canCancelOrder(order) && (
                        <div className="mt-3">
                            <Button
                                size="sm"
                                variant="outline"
                                disabled={pendingIds.has(order.id)}
                                onClick={() => onCancel(order)}
                            >
                                {pendingIds.has(order.id) ? 'Отмена…' : 'Отменить'}
                            </Button>
                        </div>
                    )}
                </>
            )}
        </section>
    )
}
