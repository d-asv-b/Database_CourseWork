import type { components } from '@/shared/api/generated'
import { Badge } from '@/shared/ui/badge'
import { cn } from '@/shared/utils'
import { formatDecimal } from '@/shared/utils/decimal'

interface MarketPair {
    market: components['schemas']['Market']
    base: string
    quote: string
}

interface MarketSelectorProps {
    pairs: MarketPair[]
    selected: MarketPair
    selectMarket: (id: string) => void
}

export function MarketSelector({ pairs, selected, selectMarket }: MarketSelectorProps) {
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
            <dl className="flex min-w-0 flex-wrap gap-x-8 gap-y-3 xl:ml-auto">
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
