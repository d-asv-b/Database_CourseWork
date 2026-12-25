import type { components } from '@/shared/api/generated'
import { Badge } from '@/shared/ui/badge'
import { cn } from '@/shared/utils'
import { formatDecimal } from '@/shared/utils/decimal'

export interface MarketPair {
    market: components['schemas']['Market']
    base: string
    quote: string
}

interface MarketHeaderProps {
    lastPrice: string | null | undefined
    pairs: MarketPair[]
    selected: MarketPair
    selectMarket: (id: string) => void
}

export function MarketHeader({ pairs, selected, selectMarket, lastPrice }: MarketHeaderProps) {
    const { market, base, quote } = selected
    const active = market.status === 'ACTIVE'
    const rules = [
        ['Шаг цены', formatDecimal(market.tick_size), quote],
        ['Шаг количества', formatDecimal(market.quantity_step), base],
        ['Мин. количество', formatDecimal(market.min_quantity), base],
    ]

    return (
        <section
            className={cn(
                'col-span-full flex flex-wrap items-center gap-4',
                'rounded-xl border bg-card p-4',
            )}
        >
            <select
                aria-label="Торговая пара"
                className={cn(
                    'max-w-full px-3 py-2 font-semibold',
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
            <Badge variant="secondary" className={active ? 'text-buy' : 'text-warning'}>
                {active ? 'Торги открыты' : 'Торги остановлены'}
            </Badge>
            <div className="min-w-0">
                <div className="text-xs text-muted-foreground">Последняя цена</div>
                <div className="font-mono text-lg font-semibold wrap-anywhere">
                    {lastPrice == null ? '—' : `${formatDecimal(lastPrice)} ${quote}`}
                </div>
            </div>
            <dl
                className={cn(
                    'grid w-full min-w-0 gap-x-4 gap-y-3 sm:grid-cols-3',
                    'xl:ml-auto xl:w-[27rem]',
                )}
            >
                {rules.map(([label, value, symbol]) => (
                    <div key={label} className="min-w-0">
                        <dt className="text-xs text-muted-foreground">{label}</dt>
                        <dd className="font-mono text-sm wrap-anywhere">
                            {value} {symbol}
                        </dd>
                    </div>
                ))}
            </dl>
        </section>
    )
}
