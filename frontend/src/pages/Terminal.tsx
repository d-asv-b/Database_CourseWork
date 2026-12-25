import { MarketChart } from '@/features/market/components/MarketChart'
import { Navigate } from 'react-router'
import { MarketHeader } from '@/features/market/components/MarketHeader'
import { OrderBook } from '@/features/market/components/OrderBook'
import { RecentTrades } from '@/features/market/components/RecentTrades'
import { useOrderBook } from '@/features/market/hooks/queries'
import { useMarketSelection } from '@/features/market/hooks/useMarketSelection'
import { Button } from '@/shared/ui/button'
import TradeLayout from '@/layouts/trade/TradeLayout'

function Placeholder({ title }: { title: string }) {
    return (
        <section className="h-full min-w-0 overflow-auto rounded-md border bg-card p-3">
            <h2>{title}</h2>
        </section>
    )
}

export default function Terminal() {
    const selection = useMarketSelection()

    if (selection.status === 'error') {
        return (
            <div role="alert" className="flex flex-wrap items-center gap-3">
                Не удалось загрузить рынки
                <Button variant="outline" onClick={selection.retry}>
                    Повторить
                </Button>
            </div>
        )
    }

    if (selection.status === 'pending') {
        return (
            <p
                role="status"
                className="grid h-full place-items-center text-center text-sm text-muted-foreground"
            >
                Загрузка рынков…
            </p>
        )
    }

    if (selection.status === 'empty') {
        return (
            <p
                role="status"
                className="grid h-full place-items-center text-center text-sm text-muted-foreground"
            >
                Нет доступных рынков
            </p>
        )
    }

    if (selection.status === 'redirect') {
        return <Navigate replace to={{ search: selection.search }} />
    }

    return <MarketView selection={selection} />
}

type ReadySelection = Extract<ReturnType<typeof useMarketSelection>, { status: 'ready' }>

function MarketView({ selection }: { selection: ReadySelection }) {
    const pair = selection.selected
    const book = useOrderBook(pair.market.id)

    return (
        <div className="flex h-full min-h-0 flex-col gap-2">
            <MarketHeader
                quoteData={book.data}
                stale={book.isError && !!book.data}
                pairs={selection.pairs}
                selected={selection.selected}
                selectMarket={selection.selectMarket}
            />

            <TradeLayout
                chart={<MarketChart pair={pair} />}
                form={<Placeholder title="Новая заявка" />}
                orders={null}
                book={
                    <OrderBook
                        pair={pair}
                        data={book.data}
                        isError={book.isError}
                        isPending={book.isPending}
                    />
                }
                trades={<RecentTrades pair={pair} />}
            />
        </div>
    )
}
