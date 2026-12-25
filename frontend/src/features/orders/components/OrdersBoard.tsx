import { useState } from 'react'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/shared/ui/tabs'
import { cn } from '@/shared/utils'
import type { MarketPair } from '@/features/market/types'
import { useCancelOrder } from '../hooks/useCancelOrder'
import { OrdersList } from './OrdersList'

interface OrdersBoardProps {
    pairs: MarketPair[]
}

export function OrdersBoard({ pairs }: OrdersBoardProps) {
    const [tab, setTab] = useState<'open' | 'history'>('open')
    const [selectedId, setSelectedId] = useState<string | null>(null)
    const cancellation = useCancelOrder()

    function changeTab(value: string) {
        setTab(value === 'history' ? 'history' : 'open')
        setSelectedId(null)
        cancellation.clearFeedback()
    }

    function toggleDetails(id: string) {
        setSelectedId((current) => (current === id ? null : id))
    }

    function closeDetails() {
        setSelectedId(null)
    }

    return (
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
            <Tabs value={tab} onValueChange={changeTab} className="min-h-0 min-w-0 flex-1 gap-1">
                <div className="flex shrink-0 flex-wrap items-center justify-between gap-2">
                    <TabsList>
                        <TabsTrigger value="open">Открытые ордера</TabsTrigger>
                        <TabsTrigger value="history">История</TabsTrigger>
                    </TabsList>
                    {cancellation.feedback && (
                        <p
                            role={cancellation.feedback.kind === 'error' ? 'alert' : 'status'}
                            className={cn(
                                'text-xs wrap-anywhere',
                                cancellation.feedback.kind === 'error'
                                    ? 'text-destructive'
                                    : 'text-muted-foreground',
                            )}
                        >
                            {cancellation.feedback.message}
                        </p>
                    )}
                </div>
                <TabsContent value="open" className="flex min-h-0 min-w-0 flex-1 flex-col">
                    <OrdersList
                        openOnly
                        pairs={pairs}
                        selectedId={selectedId}
                        onDetails={toggleDetails}
                        onClose={closeDetails}
                        onPageChange={closeDetails}
                        onCancel={cancellation.cancel}
                        pendingIds={cancellation.pendingIds}
                    />
                </TabsContent>
                <TabsContent value="history" className="flex min-h-0 min-w-0 flex-1 flex-col">
                    <OrdersList
                        openOnly={false}
                        pairs={pairs}
                        selectedId={selectedId}
                        onDetails={toggleDetails}
                        onClose={closeDetails}
                        onPageChange={closeDetails}
                        onCancel={cancellation.cancel}
                        pendingIds={cancellation.pendingIds}
                    />
                </TabsContent>
            </Tabs>
        </div>
    )
}
