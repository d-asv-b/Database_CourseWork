import { useMediaQuery } from '@/shared/hooks/useMediaQuery'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/shared/ui/tabs'
import type { TradeLayoutProps } from './TradeLayout'

export function MobileLayout({ chart, book, trades, form, orders }: TradeLayoutProps) {
    const tablet = useMediaQuery('(min-width: 48rem)')

    return (
        <div className="grid min-w-0 gap-2 md:grid-cols-2">
            <div className="col-span-full h-[40dvh] min-h-60">{chart}</div>
            {tablet ? (
                <div className="grid min-w-0 gap-2">
                    {book}
                    {trades}
                </div>
            ) : (
                <Tabs defaultValue="book" className="min-w-0">
                    <TabsList className="w-full">
                        <TabsTrigger value="book">Стакан</TabsTrigger>
                        <TabsTrigger value="trades">Сделки</TabsTrigger>
                    </TabsList>
                    <TabsContent value="book">{book}</TabsContent>
                    <TabsContent value="trades">{trades}</TabsContent>
                </Tabs>
            )}
            <div className="min-h-36">{form}</div>
            <section className="col-span-full min-h-32 rounded-md border bg-card p-3">
                <h2>Мои ордера</h2>
                {orders}
            </section>
        </div>
    )
}
