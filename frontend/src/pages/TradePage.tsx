import { Link, Navigate, useLocation } from 'react-router'
import { useAuth } from '@/features/auth/session/useAuth'
import { MarketHeader } from '@/features/market/components/MarketHeader'
import { OrderBook } from '@/features/market/components/OrderBook'
import { RecentTrades } from '@/features/market/components/RecentTrades'
import { useOrderBook } from '@/features/market/hooks/queries'
import { useMarketSelection } from '@/features/market/hooks/useMarketSelection'
import { Button } from '@/shared/ui/button'
import { cn } from '@/shared/utils'

function Panel({ title, className }: { title: string; className?: string }) {
    return (
        <section className={cn('min-w-0 rounded-xl border bg-card p-4', className)}>
            <h2>{title}</h2>
        </section>
    )
}

function Terminal() {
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
        return <p role="status">Загрузка рынков…</p>
    }

    if (selection.status === 'empty') {
        return <p role="status">Нет доступных рынков</p>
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
        <div
            className={cn(
                'grid gap-3 md:grid-cols-2',
                'xl:grid-cols-[minmax(0,55fr)_minmax(0,22fr)_minmax(0,23fr)]',
            )}
        >
            <MarketHeader
                lastPrice={book.data?.last_price}
                pairs={selection.pairs}
                selected={selection.selected}
                selectMarket={selection.selectMarket}
            />
            <Panel title="График" className="min-h-60 md:col-span-2 xl:col-span-1" />
            <div className="grid min-w-0 gap-3">
                <OrderBook pair={pair} book={book} />
                <RecentTrades pair={pair} />
            </div>
            <Panel title="Новая заявка" />
            <Panel title="Мои ордера" className="col-span-full min-h-32" />
        </div>
    )
}

export function TradePage() {
    const { status } = useAuth()
    const { search } = useLocation()

    return (
        <div className="space-y-4">
            <title>Торговый терминал · Биржа</title>
            <h1>Торговый терминал</h1>
            {status === 'initializing' && <p role="status">Проверка сессии…</p>}
            {status === 'anonymous' && (
                <div
                    className={cn(
                        'flex flex-wrap items-center justify-between gap-4',
                        'rounded-xl border bg-card p-4',
                    )}
                >
                    <p className="text-sm text-muted-foreground">
                        Для просмотра рынков и размещения заявок нужен вход в аккаунт.
                    </p>
                    <Button asChild>
                        <Link to="/login" state={{ tradeSearch: search }}>
                            Войти для торговли
                        </Link>
                    </Button>
                </div>
            )}
            {status === 'authenticated' && <Terminal />}
        </div>
    )
}
