import { useImperativeHandle, type Ref } from 'react'
import type { MarketPair } from '@/features/market/types'
import { Button } from '@/shared/ui/button'
import { cn } from '@/shared/utils'
import { formatDecimal } from '@/shared/utils/decimal'
import { limitCost } from '../schemas'
import { useOrderEntry } from '../hooks/useOrderEntry'
import { statuses } from '../statuses'
import { AmountField } from './AmountField'
import { OrderMode } from './OrderMode'
import { OrderRecovery } from './OrderRecovery'

export interface OrderFormHandle {
    selectPrice: (value: string) => void
}

interface OrderFormProps {
    pair: MarketPair
    ref: Ref<OrderFormHandle>
    stale: boolean
}

export function OrderForm({ pair, ref, stale }: OrderFormProps) {
    const entry = useOrderEntry(pair, stale)

    useImperativeHandle(ref, () => ({ selectPrice: entry.selectPrice }), [entry.selectPrice])

    const { market, base, quote } = pair
    const { form, side, type, quantity, price, pending, disabled, balance, submit } = entry
    const buy = side === 'BUY'
    const limit = type === 'LIMIT'
    const result = entry.result
    const cost = limit ? limitCost(price, quantity) : null
    const active = market.status === 'ACTIVE'

    function changeMode(nextSide: typeof side, nextType: typeof type) {
        form.setValue('side', nextSide)
        form.setValue('type', nextType)
        form.clearErrors()
        entry.clearFeedback()
    }

    return (
        <section
            aria-labelledby="order-title"
            className="h-full min-w-0 overflow-y-auto rounded-md border bg-card p-3"
        >
            <h2 id="order-title" className="mb-3">
                Новая заявка
            </h2>
            <form
                noValidate
                onSubmit={form.handleSubmit(submit)}
                aria-busy={pending}
                onChange={() => {
                    if (!pending && !entry.unresolved) {
                        entry.clearFeedback()
                    }
                }}
            >
                <fieldset className="min-w-0 space-y-3" disabled={pending}>
                    <OrderMode side={side} type={type} changeMode={changeMode} />
                    <div className="flex flex-wrap justify-between gap-1 text-xs">
                        <span className="text-muted-foreground">Доступно</span>
                        <span className="font-mono wrap-anywhere">
                            {formatDecimal(balance)} {buy ? quote : base}
                        </span>
                    </div>
                    {limit && (
                        <AmountField
                            form={form}
                            name="price"
                            label="Цена"
                            symbol={quote}
                            hint={`Шаг ${formatDecimal(market.tick_size)}`}
                        />
                    )}
                    <AmountField
                        form={form}
                        name="quantity"
                        label="Количество"
                        symbol={base}
                        hint={`Мин. ${formatDecimal(market.min_quantity)} · шаг ${formatDecimal(market.quantity_step)}`}
                    />
                    {!limit && buy && (
                        <AmountField
                            form={form}
                            name="budget"
                            label="Максимальный бюджет"
                            symbol={quote}
                        />
                    )}
                    {limit ? (
                        <div className="flex flex-wrap justify-between gap-1 text-sm">
                            <span className="text-muted-foreground">Стоимость</span>
                            <span className="font-mono wrap-anywhere">
                                {cost ?? '—'} {quote}
                            </span>
                        </div>
                    ) : (
                        <p className="text-xs text-muted-foreground">
                            По доступным ценам стакана. Неисполненный остаток будет отменён.
                        </p>
                    )}
                    {stale && (
                        <p role="alert" className="text-sm text-warning">
                            Не удалось обновить правила рынка. Отправка временно недоступна.
                        </p>
                    )}
                    {!active && (
                        <p className="text-sm text-warning">Размещение заявок приостановлено</p>
                    )}
                    {entry.balanceError && (
                        <p role="alert" className="text-sm text-warning">
                            Не удалось обновить баланс
                        </p>
                    )}
                    <Button
                        type="submit"
                        disabled={disabled || !!entry.unresolved}
                        className={cn(
                            'w-full text-white dark:text-background',
                            buy ? 'bg-buy hover:bg-buy/90' : 'bg-sell hover:bg-sell/90',
                        )}
                    >
                        {pending ? 'Отправка…' : `${buy ? 'Купить' : 'Продать'} ${base}`}
                    </Button>
                </fieldset>
                {entry.error && (
                    <p role="alert" className="mt-2 text-sm text-destructive">
                        {entry.error}
                    </p>
                )}
                {result && (
                    <p role="status" className="mt-2 text-sm wrap-anywhere">
                        Заявка №{result.order.id} · {result.pair.base}/{result.pair.quote} ·{' '}
                        {result.order.matching_pending
                            ? 'Обрабатывается'
                            : statuses[result.order.status]}
                    </p>
                )}
            </form>
            {entry.unresolved && !pending && (
                <OrderRecovery
                    attempt={entry.unresolved}
                    disabled={entry.retryDisabled}
                    retry={entry.retry}
                    dismiss={entry.dismiss}
                />
            )}
        </section>
    )
}
