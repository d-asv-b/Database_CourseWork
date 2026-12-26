import { useRef } from 'react'
import { Navigate } from 'react-router'
import { MarketChart } from '@/features/market/components/MarketChart'
import { MarketHeader } from '@/features/market/components/MarketHeader'
import { OrderBook } from '@/features/market/components/OrderBook'
import { RecentTrades } from '@/features/market/components/RecentTrades'
import { useOrderBook } from '@/features/market/hooks/queries'
import { useMarketEvents } from '@/features/market/hooks/useMarketEvents'
import { useMarketSelection } from '@/features/market/hooks/useMarketSelection'
import { OrderForm, type OrderFormHandle } from '@/features/orders/components/OrderForm'
import { OrdersBoard } from '@/features/orders/components/OrdersBoard'
import TradeLayout from '@/layouts/trade/TradeLayout'
import { Button } from '@/shared/ui/button'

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
    useMarketEvents(pair.market.id)
    const orderForm = useRef<OrderFormHandle>(null)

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
                form={
                    <OrderForm
                        key={pair.market.id}
                        pair={pair}
                        stale={selection.stale}
                        ref={orderForm}
                    />
                }
                orders={<OrdersBoard pairs={selection.pairs} />}
                book={
                    <OrderBook
                        onPrice={(value) => orderForm.current?.selectPrice(value)}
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
