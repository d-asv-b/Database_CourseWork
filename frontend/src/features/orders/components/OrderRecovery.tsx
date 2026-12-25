import { Button } from '@/shared/ui/button'
import { formatDecimal } from '@/shared/utils/decimal'
import { useOrders } from '../hooks/queries'
import type { Attempt } from '../recovery'
import { statuses } from '../statuses'

interface RecoveryProps {
    attempt: Attempt
    disabled: boolean
    retry: () => void
    dismiss: () => void
}

export function OrderRecovery({ attempt, disabled, retry, dismiss }: RecoveryProps) {
    const history = useOrders()
    const checked =
        history.isFetchedAfterMount && history.isSuccess && history.fetchStatus === 'idle'
    const { body, pair } = attempt
    const orders = history.data?.items.filter((order) => order.market_id === body.market_id)

    return (
        <div
            role="region"
            aria-label="Восстановление заявки"
            className="mt-3 space-y-2 text-sm wrap-anywhere"
        >
            <p role="alert" className="text-warning">
                Проверьте ордера перед повтором. Заявка могла исполниться.
            </p>
            <p className="font-medium">
                {pair.base}/{pair.quote}
            </p>
            <p>
                {body.side} {body.order_type} · {body.quantity} {pair.base}
                {body.order_type === 'LIMIT' && body.price && ` по ${body.price} ${pair.quote}`}
                {body.order_type === 'MARKET' &&
                    body.side === 'BUY' &&
                    body.max_quote_amount &&
                    ` · бюджет ${body.max_quote_amount} ${pair.quote}`}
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
                    Повторить ту же заявку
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
