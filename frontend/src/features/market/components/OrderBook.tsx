import Decimal from 'decimal.js'
import type { components } from '@/shared/api/generated'
import { cn } from '@/shared/utils'
import { formatDecimal } from '@/shared/utils/decimal'
import type { useOrderBook } from '../hooks/queries'
import type { MarketPair } from './MarketHeader'

type Level = components['schemas']['PriceLevel']

function Levels({ levels, side, max }: { levels: Level[]; side: 'buy' | 'sell'; max: Decimal }) {
    const sell = side === 'sell'
    // API отдаёт лучшие цены первыми. Оставляем лучшую продажу у спреда.
    const rows = sell ? [...levels].reverse() : levels

    return (
        <ul aria-label={sell ? 'Продажа' : 'Покупка'}>
            {rows.map(({ price, quantity }) => {
                const width = new Decimal(quantity).div(max).times(100).toFixed(2)

                return (
                    <li
                        key={price}
                        className={cn(
                            'relative isolate grid grid-cols-2 gap-2 px-3 py-0.5',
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
                    </li>
                )
            })}
        </ul>
    )
}

function Depth({ data, pair }: { data: components['schemas']['OrderBook']; pair: MarketPair }) {
    const { asks, bids, spread } = data
    if (!asks.length && !bids.length) {
        return <p className="my-auto px-3 text-center text-sm text-muted-foreground">Стакан пуст</p>
    }

    const max = Decimal.max(...[...asks, ...bids].map((level) => level.quantity))

    return (
        <>
            <div className="grid grid-cols-2 gap-2 px-3 pb-1 text-xs wrap-anywhere text-muted-foreground">
                <span>Цена, {pair.quote}</span>
                <span className="text-right">Объём, {pair.base}</span>
            </div>
            <Levels levels={asks} side="sell" max={max} />
            <div className="my-1 flex flex-wrap justify-between gap-1 border-y px-3 py-2 text-xs">
                <span className="text-muted-foreground">Спред</span>
                <span className="font-mono wrap-anywhere">{formatDecimal(spread)}</span>
            </div>
            <Levels levels={bids} side="buy" max={max} />
        </>
    )
}

export function OrderBook({
    pair,
    book,
}: {
    pair: MarketPair
    book: ReturnType<typeof useOrderBook>
}) {
    return (
        <section
            aria-labelledby="book-title"
            className="flex min-w-0 flex-col rounded-xl border bg-card py-3"
        >
            <h2 id="book-title" className="mb-3 px-3">
                Стакан заявок
            </h2>
            {book.isPending && (
                <p role="status" className="px-3 text-sm">
                    Загрузка стакана…
                </p>
            )}
            {book.isError && (
                <p role="alert" className="px-3 text-sm text-warning">
                    Не удалось обновить стакан
                </p>
            )}
            {book.data && <Depth data={book.data} pair={pair} />}
        </section>
    )
}
