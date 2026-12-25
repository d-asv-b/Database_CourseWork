import Decimal from 'decimal.js'
import type { components } from '@/shared/api/generated'
import { cn } from '@/shared/utils'
import { formatDecimal } from '@/shared/utils/decimal'
import type { MarketPair } from '../types'

type Level = components['schemas']['PriceLevel']

type PricePicker = { onPrice: (price: string) => void }

function Levels({
    levels,
    side,
    max,
    onPrice,
}: PricePicker & { levels: Level[]; side: 'buy' | 'sell'; max: Decimal }) {
    const sell = side === 'sell'
    // API отдаёт лучшие цены первыми. Оставляем лучшую продажу у спреда.
    const rows = sell ? [...levels].reverse() : levels

    return (
        <div className={cn('min-h-0 overflow-y-auto xl:flex-1', sell && 'flex flex-col-reverse')}>
            <ul className="shrink-0" aria-label={sell ? 'Продажа' : 'Покупка'}>
                {rows.map(({ price, quantity }) => {
                    const width = new Decimal(quantity).div(max).times(100).toFixed(2)

                    return (
                        <li key={price}>
                            <button
                                type="button"
                                onClick={() => onPrice(price)}
                                aria-label={`Подставить цену ${formatDecimal(price)}`}
                                className={cn(
                                    'relative isolate grid w-full grid-cols-2 gap-2 px-3 py-0.5',
                                    'text-left hover:bg-muted focus-visible:-outline-offset-2',
                                    'font-mono text-xs wrap-anywhere',
                                )}
                            >
                                <span
                                    aria-hidden="true"
                                    className={cn(
                                        'absolute inset-y-0 right-0 -z-10',
                                        sell ? 'bg-sell/15' : 'bg-buy/15',
                                    )}
                                    style={{ width: `${width}%` }}
                                />
                                <span className={sell ? 'text-sell' : 'text-buy'}>
                                    {formatDecimal(price)}
                                </span>
                                <span className="text-right">{formatDecimal(quantity)}</span>
                            </button>
                        </li>
                    )
                })}
            </ul>
        </div>
    )
}

function Depth({
    data,
    pair,
    onPrice,
}: PricePicker & { data: components['schemas']['OrderBook']; pair: MarketPair }) {
    const { asks, bids, spread } = data

    if (!asks.length && !bids.length) {
        return <p className="my-auto px-3 text-center text-sm text-muted-foreground">Стакан пуст</p>
    }

    const max = Decimal.max(...[...asks, ...bids].map((level) => level.quantity))

    return (
        <>
            <div
                className={cn(
                    'grid shrink-0 grid-cols-2 gap-2 px-3 pb-1',
                    'text-xs wrap-anywhere text-muted-foreground',
                )}
            >
                <span>Цена, {pair.quote}</span>
                <span className="text-right">Объём, {pair.base}</span>
            </div>
            <Levels onPrice={onPrice} levels={asks} side="sell" max={max} />
            <div
                className={cn(
                    'my-1 flex shrink-0 flex-wrap justify-between gap-1',
                    'border-y px-3 py-1 text-xs',
                )}
            >
                <span className="text-muted-foreground">Спред</span>
                <span className="font-mono wrap-anywhere">{formatDecimal(spread)}</span>
            </div>
            <Levels onPrice={onPrice} levels={bids} side="buy" max={max} />
        </>
    )
}

interface OrderBookProps extends PricePicker {
    pair: MarketPair
    data?: components['schemas']['OrderBook']
    isPending: boolean
    isError: boolean
}

export function OrderBook({ pair, data, isPending, isError, onPrice }: OrderBookProps) {
    return (
        <section
            aria-labelledby="book-title"
            className={cn('flex h-full min-w-0 flex-col py-2', 'rounded-md border bg-card')}
        >
            <h2 id="book-title" className="mb-1 px-3">
                Стакан заявок
            </h2>
            {isPending && (
                <p role="status" className="my-auto px-3 text-center text-sm text-muted-foreground">
                    Загрузка стакана…
                </p>
            )}
            {isError && (
                <p role="alert" className="px-3 text-sm text-warning">
                    Не удалось обновить стакан
                </p>
            )}
            {data && <Depth onPrice={onPrice} key={pair.market.id} data={data} pair={pair} />}
        </section>
    )
}
