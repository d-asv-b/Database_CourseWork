import { Fragment } from 'react'
import { Badge } from '@/shared/ui/badge'
import { Button } from '@/shared/ui/button'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/shared/ui/table'
import { cn } from '@/shared/utils'
import type { MarketPair } from '@/features/market/types'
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
import { OrderDetails } from './OrderDetails'

interface OrdersTableProps {
    items: Order[]
    pairs: MarketPair[]
    selectedId: string | null
    onDetails: (id: string) => void
    onClose: () => void
    onCancel: (order: Order) => void
    pendingIds: ReadonlySet<string>
}

function statusTone(order: Pick<Order, 'status' | 'matching_pending'>) {
    if (order.matching_pending || order.status === 'PARTIALLY_FILLED') {
        return 'border-warning/40 text-warning'
    }
    if (order.status === 'OPEN') {
        return 'border-buy/40 text-buy'
    }
    if (order.status === 'REJECTED') {
        return 'border-destructive/40 text-destructive'
    }
    return 'text-muted-foreground'
}

export function OrdersTable({
    items,
    pairs,
    selectedId,
    onDetails,
    onClose,
    onCancel,
    pendingIds,
}: OrdersTableProps) {
    return (
        <Table className="min-w-[760px] text-xs">
            <TableHeader className="bg-card [&_th]:sticky [&_th]:top-0 [&_th]:z-10 [&_th]:bg-card [&_th]:shadow-[inset_0_-1px_0_0_var(--color-border)]">
                <TableRow className="hover:bg-transparent">
                    <TableHead>Пара</TableHead>
                    <TableHead>Создан, UTC</TableHead>
                    <TableHead>Сторона</TableHead>
                    <TableHead>Тип</TableHead>
                    <TableHead className="text-right">Цена</TableHead>
                    <TableHead className="text-right">Количество</TableHead>
                    <TableHead className="text-right">Исполнено</TableHead>
                    <TableHead className="text-right">Остаток</TableHead>
                    <TableHead>Статус</TableHead>
                    <TableHead>
                        <span className="sr-only">Действия</span>
                    </TableHead>
                </TableRow>
            </TableHeader>
            <TableBody>
                {items.map((order) => {
                    const amounts = orderQuantities(order)
                    const pending = pendingIds.has(order.id)

                    const selected = selectedId === order.id

                    return (
                        <Fragment key={order.id}>
                            <TableRow data-state={selected ? 'selected' : undefined}>
                                <TableCell className="font-medium">
                                    {orderPairLabel(pairs, order.market_id)}
                                </TableCell>
                                <TableCell>
                                    <time dateTime={order.created_at} title={order.created_at}>
                                        {formatOrderTime(order.created_at)}
                                    </time>
                                </TableCell>
                                <TableCell
                                    className={cn(order.side === 'BUY' ? 'text-buy' : 'text-sell')}
                                >
                                    {sideLabel(order.side)}
                                </TableCell>
                                <TableCell>{typeLabel(order.order_type)}</TableCell>
                                <TableCell className="text-right font-mono">
                                    {formatOrderAmount(order.price)}
                                </TableCell>
                                <TableCell className="text-right font-mono">
                                    {amounts.quantity}
                                </TableCell>
                                <TableCell className="text-right font-mono">
                                    {amounts.filled}
                                </TableCell>
                                <TableCell className="text-right font-mono">
                                    {amounts.remaining}
                                </TableCell>
                                <TableCell>
                                    <Badge
                                        variant="outline"
                                        className={statusTone(order)}
                                        title={`Ордер №${order.id}`}
                                    >
                                        {orderStatusLabel(order)}
                                    </Badge>
                                </TableCell>
                                <TableCell>
                                    <div className="flex justify-end gap-1">
                                        <Button
                                            size="sm"
                                            variant="ghost"
                                            aria-expanded={selected}
                                            title={`Детали ордера №${order.id}`}
                                            onClick={() => onDetails(order.id)}
                                        >
                                            Детали
                                        </Button>
                                        {canCancelOrder(order) && (
                                            <Button
                                                size="sm"
                                                variant="outline"
                                                disabled={pending}
                                                title={`Отменить ордер №${order.id}`}
                                                onClick={() => onCancel(order)}
                                            >
                                                {pending ? 'Отмена…' : 'Отменить'}
                                            </Button>
                                        )}
                                    </div>
                                </TableCell>
                            </TableRow>
                            {selected && (
                                <TableRow className="bg-muted/30 hover:bg-transparent">
                                    <TableCell colSpan={10} className="p-0 whitespace-normal">
                                        <OrderDetails
                                            id={order.id}
                                            pairs={pairs}
                                            onClose={onClose}
                                            onCancel={onCancel}
                                            pendingIds={pendingIds}
                                        />
                                    </TableCell>
                                </TableRow>
                            )}
                        </Fragment>
                    )
                })}
            </TableBody>
        </Table>
    )
}
