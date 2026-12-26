import type { Asset, Market } from './types'
import { useMediaQuery } from '@/shared/hooks/useMediaQuery'
import { Badge } from '@/shared/ui/badge'
import { Button } from '@/shared/ui/button'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/shared/ui/table'

export interface MarketListProps {
    markets: readonly Market[]
    assets: readonly Asset[]
    disabled: boolean
    onEdit: (market: Market) => void
    onToggle: (market: Market) => void
}

// Подпись пары экспортируется вместе со списком, чтобы страница и тесты использовали один формат.
// eslint-disable-next-line react-refresh/only-export-components
export function marketLabel(market: Market, assets: readonly Asset[]): string {
    const base = assets.find((asset) => asset.id === market.base_asset_id)
    const quote = assets.find((asset) => asset.id === market.quote_asset_id)
    const baseSymbol = base?.symbol ?? market.base_asset_id
    const quoteSymbol = quote?.symbol ?? market.quote_asset_id

    return `${baseSymbol}/${quoteSymbol}`
}

function statusLabel(market: Market): string {
    return market.status === 'ACTIVE' ? 'Активен' : 'Неактивен'
}

function MarketStatus({ market }: { market: Market }) {
    const active = market.status === 'ACTIVE'

    return (
        <Badge variant="secondary" className={active ? 'text-buy' : 'text-warning'}>
            {statusLabel(market)}
        </Badge>
    )
}

interface MarketActionsProps {
    market: Market
    label: string
    disabled: boolean
    onEdit: MarketListProps['onEdit']
    onToggle: MarketListProps['onToggle']
}

function MarketActions({ market, label, disabled, onEdit, onToggle }: MarketActionsProps) {
    const active = market.status === 'ACTIVE'

    return (
        <div className="flex flex-wrap items-center gap-2">
            {!active && (
                <Button
                    size="sm"
                    variant="outline"
                    disabled={disabled}
                    aria-label={`Изменить ${label}`}
                    onClick={() => onEdit(market)}
                >
                    Изменить
                </Button>
            )}
            <Button
                size="sm"
                variant={active ? 'destructive' : 'default'}
                disabled={disabled}
                aria-label={`${active ? 'Деактивировать' : 'Активировать'} ${label}`}
                onClick={() => onToggle(market)}
            >
                {active ? 'Деактивировать' : 'Активировать'}
            </Button>
        </div>
    )
}

const actionCellClass =
    'sticky right-0 z-10 bg-background pl-3 shadow-[-8px_0_8px_-8px_rgba(0,0,0,0.35)]'

function MarketsTable({ markets, assets, disabled, onEdit, onToggle }: MarketListProps) {
    return (
        <Table aria-label="Справочник рынков" className="text-sm">
            <TableHeader>
                <TableRow className="hover:bg-transparent">
                    <TableHead>Пара</TableHead>
                    <TableHead className="text-right">Шаг цены</TableHead>
                    <TableHead className="text-right">Шаг количества</TableHead>
                    <TableHead className="text-right">Мин. количество</TableHead>
                    <TableHead>Статус</TableHead>
                    <TableHead className={actionCellClass}>
                        <span className="sr-only">Действия</span>
                    </TableHead>
                </TableRow>
            </TableHeader>
            <TableBody>
                {markets.map((market) => {
                    const label = marketLabel(market, assets)

                    return (
                        <TableRow key={market.id}>
                            <TableCell className="font-medium whitespace-nowrap">{label}</TableCell>
                            <TableCell className="text-right font-mono whitespace-nowrap">
                                {market.tick_size}
                            </TableCell>
                            <TableCell className="text-right font-mono whitespace-nowrap">
                                {market.quantity_step}
                            </TableCell>
                            <TableCell className="text-right font-mono whitespace-nowrap">
                                {market.min_quantity}
                            </TableCell>
                            <TableCell>
                                <MarketStatus market={market} />
                            </TableCell>
                            <TableCell className={actionCellClass}>
                                <MarketActions
                                    market={market}
                                    label={label}
                                    disabled={disabled}
                                    onEdit={onEdit}
                                    onToggle={onToggle}
                                />
                            </TableCell>
                        </TableRow>
                    )
                })}
            </TableBody>
        </Table>
    )
}

function MarketRow({ label, value }: { label: string; value: string }) {
    return (
        <div className="flex justify-between gap-2">
            <dt className="shrink-0 text-muted-foreground">{label}</dt>
            <dd className="text-right font-mono wrap-anywhere">{value}</dd>
        </div>
    )
}

function MarketsCards({ markets, assets, disabled, onEdit, onToggle }: MarketListProps) {
    return (
        <ul aria-label="Справочник рынков" className="space-y-3">
            {markets.map((market) => {
                const label = marketLabel(market, assets)

                return (
                    <li key={market.id} className="rounded-md border bg-card p-3">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="flex flex-wrap items-center gap-2">
                                <h3 className="font-medium whitespace-nowrap">{label}</h3>
                                <MarketStatus market={market} />
                            </div>
                            <MarketActions
                                market={market}
                                label={label}
                                disabled={disabled}
                                onEdit={onEdit}
                                onToggle={onToggle}
                            />
                        </div>
                        <dl className="mt-2 space-y-1 text-sm">
                            <MarketRow label="Шаг цены" value={market.tick_size} />
                            <MarketRow label="Шаг количества" value={market.quantity_step} />
                            <MarketRow label="Мин. количество" value={market.min_quantity} />
                        </dl>
                    </li>
                )
            })}
        </ul>
    )
}

export function MarketList(props: MarketListProps) {
    const desktop = useMediaQuery('(min-width: 48rem)')

    if (desktop) {
        return <MarketsTable {...props} />
    }

    return <MarketsCards {...props} />
}
