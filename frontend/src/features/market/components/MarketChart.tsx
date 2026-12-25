import { lazy, Suspense, useState } from 'react'
import { cn } from '@/shared/utils'
import { intervals, type Interval } from '../candles'
import { useCandles } from '../hooks/queries'
import type { MarketPair } from '../types'

const CandlePlot = lazy(() => import('./CandlePlot'))

export function MarketChart({ pair }: { pair: MarketPair }) {
    const [interval, setIntervalValue] = useState<Interval>('15m')
    const { data, isPending, isError } = useCandles(pair.market.id, interval)
    const loading = (
        <p role="status" className="m-auto text-sm text-muted-foreground">
            Загрузка графика…
        </p>
    )

    return (
        <section
            aria-labelledby="chart-title"
            className="flex h-full min-w-0 flex-col overflow-hidden rounded-md border bg-card"
        >
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 border-b px-3 py-1.5">
                <h2 id="chart-title">График</h2>
                <div role="group" aria-label="Интервал свечей" className="flex gap-0.5">
                    {intervals.map((value) => (
                        <button
                            key={value}
                            type="button"
                            aria-pressed={value === interval}
                            onClick={() => setIntervalValue(value)}
                            className={cn(
                                'rounded px-2 py-1 font-mono text-xs text-muted-foreground',
                                'hover:bg-accent aria-pressed:bg-muted aria-pressed:text-primary',
                            )}
                        >
                            {value}
                        </button>
                    ))}
                </div>
                <span className="ml-auto hidden text-xs text-muted-foreground sm:inline">UTC</span>
            </div>
            {isError && (
                <p role="alert" className="p-2 text-center text-sm text-warning">
                    Не удалось обновить график
                </p>
            )}
            {isPending && loading}
            {data &&
                (data.items.length === 0 ? (
                    <p className="m-auto text-center text-sm text-muted-foreground">
                        Нет сделок за этот период
                    </p>
                ) : (
                    <Suspense fallback={loading}>
                        <CandlePlot
                            key={`${pair.market.id}:${interval}`}
                            candles={data.items}
                            pair={pair}
                            interval={interval}
                        />
                    </Suspense>
                ))}
        </section>
    )
}
