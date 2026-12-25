import { formatDecimal } from '@/shared/utils/decimal'
import { formatUtc } from '@/shared/utils/datetime'
import { useRecentTrades } from '../hooks/queries'
import type { MarketPair } from './MarketHeader'

export function RecentTrades({ pair }: { pair: MarketPair }) {
    const { data, isPending, isError } = useRecentTrades(pair.market.id)

    return (
        <section
            aria-labelledby="trades-title"
            className="flex min-w-0 flex-col rounded-xl border bg-card p-3"
        >
            <h2 id="trades-title" className="mb-3">
                Последние сделки
            </h2>
            {isPending && (
                <p role="status" className="text-sm">
                    Загрузка сделок…
                </p>
            )}
            {isError && (
                <p role="alert" className="text-sm text-warning">
                    Не удалось обновить сделки
                </p>
            )}
            {data &&
                (data.items.length === 0 ? (
                    <p className="my-auto text-center text-sm text-muted-foreground">
                        Сделок пока нет
                    </p>
                ) : (
                    <div className="max-h-60 overflow-y-auto">
                        <table
                            aria-labelledby="trades-title"
                            className="w-full table-fixed text-right text-xs wrap-anywhere"
                        >
                            <thead className="sticky top-0 bg-card text-muted-foreground">
                                <tr>
                                    <th className="pb-1 text-left font-normal">
                                        Цена, {pair.quote}
                                    </th>
                                    <th className="px-1 pb-1 font-normal">Объём, {pair.base}</th>
                                    <th className="w-16 pb-1 font-normal">UTC</th>
                                </tr>
                            </thead>
                            <tbody className="font-mono">
                                {data.items.map((trade) => (
                                    <tr key={trade.id}>
                                        <td className="py-0.5 text-left">
                                            {formatDecimal(trade.price)}
                                        </td>
                                        <td className="px-1">{formatDecimal(trade.quantity)}</td>
                                        <td className="text-muted-foreground">
                                            <time dateTime={trade.executed_at}>
                                                {formatUtc(trade.executed_at)}
                                            </time>
                                        </td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                ))}
        </section>
    )
}
