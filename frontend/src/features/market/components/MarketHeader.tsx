import { Info } from 'lucide-react'
import { Button } from '@/shared/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '@/shared/ui/popover'
import type { components } from '@/shared/api/generated'
import { Badge } from '@/shared/ui/badge'
import { cn } from '@/shared/utils'
import { formatDecimal } from '@/shared/utils/decimal'
import type { MarketPair } from '../types'

interface MarketHeaderProps {
    quoteData?: components['schemas']['MarketQuote']
    stale: boolean
    pairs: MarketPair[]
    selected: MarketPair
    selectMarket: (id: string) => void
}

export function MarketHeader({
    pairs,
    selected,
    selectMarket,
    quoteData,
    stale,
}: MarketHeaderProps) {
    const { market, base, quote } = selected
    const active = market.status === 'ACTIVE'
    const quotes = [
        ['Последняя цена', quoteData?.last_price],
        ['Лучший BID', quoteData?.best_bid],
        ['Лучший ASK', quoteData?.best_ask],
        ['Спред', quoteData?.spread],
    ] as const
    const rules = [
        ['Шаг цены', formatDecimal(market.tick_size), quote],
        ['Шаг количества', formatDecimal(market.quantity_step), base],
        ['Мин. количество', formatDecimal(market.min_quantity), base],
    ]

    return (
        <section
            className={cn(
                'flex flex-wrap items-center gap-x-3 gap-y-1',
                'rounded-md border bg-card px-3 py-1.5',
            )}
        >
            <select
                aria-label="Торговая пара"
                className={cn(
                    'max-w-[calc(100%-3rem)] px-2 py-1.5 font-semibold',
                    'rounded-md border border-input bg-card',
                )}
                value={market.id}
                onChange={(event) => selectMarket(event.target.value)}
            >
                {pairs.map((pair) => (
                    <option key={pair.market.id} value={pair.market.id}>
                        {pair.base}/{pair.quote}
                    </option>
                ))}
            </select>
            <Popover>
                <PopoverTrigger asChild>
                    <Button variant="ghost" size="icon-sm" aria-label="Информация о рынке">
                        <Info />
                    </Button>
                </PopoverTrigger>
                <PopoverContent
                    collisionPadding={8}
                    aria-label="Информация о рынке"
                    className="w-80 max-w-[calc(100vw-1rem)] wrap-anywhere"
                >
                    <h2>
                        {base}/{quote}
                    </h2>
                    <p className="text-sm text-muted-foreground">
                        {selected.baseName} / {selected.quoteName}
                    </p>
                    <dl className="mt-3 space-y-2 border-t pt-3 text-sm">
                        {rules.map(([label, value, symbol]) => (
                            <div key={label} className="flex justify-between gap-3">
                                <dt className="shrink-0 text-muted-foreground">{label}</dt>
                                <dd className="text-right font-mono">
                                    {value} {symbol}
                                </dd>
                            </div>
                        ))}
                        <div className="flex justify-between gap-3 border-t pt-2">
                            <dt>Базовый актив</dt>
                            <dd>{base}</dd>
                        </div>
                        <div className="flex justify-between gap-3">
                            <dt>Котируемый актив</dt>
                            <dd>{quote}</dd>
                        </div>
                    </dl>
                </PopoverContent>
            </Popover>
            <Badge variant="secondary" className={active ? 'text-buy' : 'text-warning'}>
                {active ? 'Торги открыты' : 'Торги остановлены'}
            </Badge>
            <dl className="flex min-w-0 flex-wrap gap-x-6 gap-y-1">
                {quotes.map(([label, value]) => (
                    <div key={label} className="min-w-0">
                        <dt className="text-xs text-muted-foreground">{label}</dt>
                        <dd className="font-mono font-semibold wrap-anywhere">
                            {value == null ? '—' : `${formatDecimal(value)} ${quote}`}
                        </dd>
                    </div>
                ))}
            </dl>
            {stale && (
                <span role="status" className="text-sm text-warning">
                    Котировки могут быть устаревшими
                </span>
            )}
        </section>
    )
}
