import type { MarketPair } from '@/features/market/types'
import { Button } from '@/shared/ui/button'
import { formatDecimal } from '@/shared/utils/decimal'
import { useOrders } from '../hooks/queries'
import type { OrderDraft } from '../schemas'
import { statuses } from '../statuses'

interface RecoveryProps {
    pair: MarketPair
    draft: OrderDraft
    disabled: boolean
    retry: () => void
    dismiss: () => void
}

export function OrderRecovery({ pair, draft, disabled, retry, dismiss }: RecoveryProps) {
    const history = useOrders()
    const checked =
        history.isFetchedAfterMount && history.isSuccess && history.fetchStatus === 'idle'
    const orders = history.data?.items.filter((order) => order.market_id === pair.market.id)

    return (
        <div className="mt-3 space-y-2 text-sm wrap-anywhere">
            <p role="alert" className="text-warning">
                Проверьте ордера перед повтором. Заявка могла исполниться.
            </p>
            <p>
                {draft.side} {draft.type} · {draft.quantity} {pair.base}
                {draft.type === 'LIMIT' && ` по ${draft.price} ${pair.quote}`}
                {draft.type === 'MARKET' &&
                    draft.side === 'BUY' &&
                    ` · бюджет ${draft.budget} ${pair.quote}`}
            </p>
            {history.isFetching && <p role="status">Проверяем ордера…</p>}
            {history.isError && <p>Не удалось загрузить ордера.</p>}
            {history.isPaused && <p>Ожидаем подключения к сети.</p>}
            {checked && (
                <>
                    <p>По этой паре среди последних 50 ордеров</p>
                    {!orders?.length && <p>Совпадений нет. Это не подтверждает отказ.</p>}
                    <ul className="max-h-40 space-y-1 overflow-y-auto text-xs">
                        {orders?.map((order) => (
                            <li key={order.id}>
                                №{order.id} · {order.side} {order.order_type} ·{' '}
                                {formatDecimal(order.quantity)} {pair.base}
                                {order.price &&
                                    ` по ${formatDecimal(order.price)} ${pair.quote}`} ·{' '}
                                {order.matching_pending ? 'Обрабатывается' : statuses[order.status]}
                            </li>
                        ))}
                    </ul>
                </>
            )}
            <div className="flex flex-wrap gap-2">
                <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={history.isFetching}
                    onClick={() => void history.refetch()}
                >
                    Обновить ордера
                </Button>
                <Button type="button" size="sm" disabled={disabled || !checked} onClick={retry}>
                    Повторить с тем же ключом
                </Button>
                <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={!checked}
                    onClick={dismiss}
                >
                    Проверил, новая заявка
                </Button>
            </div>
        </div>
    )
}
