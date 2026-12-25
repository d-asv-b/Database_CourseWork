import { useEffect, useState } from 'react'
import { Button } from '@/shared/ui/button'
import { cn } from '@/shared/utils'
import type { MarketPair } from '@/features/market/types'
import { useOrders } from '../hooks/queries'
import type { Order } from '../types'
import { OrdersTable } from './OrdersTable'

interface OrdersListProps {
    openOnly: boolean
    pairs: MarketPair[]
    selectedId: string | null
    onDetails: (id: string) => void
    onClose: () => void
    onPageChange: () => void
    onCancel: (order: Order) => void
    pendingIds: ReadonlySet<string>
}

export function OrdersList({
    openOnly,
    pairs,
    selectedId,
    onDetails,
    onClose,
    onPageChange,
    onCancel,
    pendingIds,
}: OrdersListProps) {
    const [cursors, setCursors] = useState<(string | undefined)[]>([undefined])
    const [page, setPage] = useState(0)
    const before = cursors[page]
    const query = useOrders(before, openOnly)
    const data = query.data
    const hasPrevious = page > 0
    const hasNext = Boolean(data?.next_before)

    useEffect(() => {
        if (selectedId && data && !data.items.some((item) => item.id === selectedId)) {
            onClose()
        }
    }, [data, onClose, selectedId])

    function previousPage() {
        onPageChange()
        setPage((current) => Math.max(0, current - 1))
    }

    function nextPage() {
        const next = data?.next_before

        if (!next) {
            return
        }

        onPageChange()
        setCursors((current) => [...current.slice(0, page + 1), next])
        setPage((current) => current + 1)
    }

    return (
        <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-1">
            {query.isPending && (
                <p
                    role="status"
                    className="shrink-0 py-2 text-center text-xs text-muted-foreground"
                >
                    Загрузка ордеров…
                </p>
            )}
            {query.isError && !data && (
                <div
                    role="alert"
                    className="flex shrink-0 flex-wrap items-center gap-2 text-xs text-warning"
                >
                    Не удалось загрузить ордера
                    <Button size="sm" variant="outline" onClick={() => void query.refetch()}>
                        Повторить
                    </Button>
                    {hasPrevious && (
                        <Button
                            size="sm"
                            variant="outline"
                            disabled={query.isFetching}
                            onClick={previousPage}
                        >
                            Назад
                        </Button>
                    )}
                </div>
            )}
            {query.isError && data && (
                <p role="alert" className="shrink-0 text-xs text-warning">
                    Не удалось обновить ордера
                </p>
            )}
            {data && data.items.length === 0 && (
                <p
                    role="status"
                    className="shrink-0 py-2 text-center text-xs text-muted-foreground"
                >
                    {openOnly ? 'Открытых ордеров нет' : 'История ордеров пуста'}
                </p>
            )}
            {data && data.items.length > 0 && (
                <div className="min-h-0 min-w-0 flex-1 overflow-auto [&_[data-slot=table-container]]:overflow-visible!">
                    <OrdersTable
                        items={data.items}
                        pairs={pairs}
                        selectedId={selectedId}
                        onDetails={onDetails}
                        onClose={onClose}
                        onCancel={onCancel}
                        pendingIds={pendingIds}
                    />
                </div>
            )}
            {data && (hasPrevious || hasNext) && (
                <div className="flex shrink-0 flex-wrap items-center justify-between gap-2">
                    <span className={cn('text-xs text-muted-foreground')}>Страница {page + 1}</span>
                    <div className="flex flex-wrap gap-1">
                        <Button
                            size="sm"
                            variant="outline"
                            disabled={!hasPrevious || query.isFetching}
                            onClick={previousPage}
                        >
                            Назад
                        </Button>
                        <Button
                            size="sm"
                            variant="outline"
                            disabled={!hasNext || query.isFetching}
                            onClick={nextPage}
                        >
                            Вперёд
                        </Button>
                    </div>
                </div>
            )}
        </div>
    )
}
