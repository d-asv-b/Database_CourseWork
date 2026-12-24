import { ChartCandlestick } from 'lucide-react'

export function Brand() {
    return (
        <span className="inline-flex items-center gap-2 rounded-md text-lg font-semibold tracking-tight">
            <span className="grid size-8 place-items-center rounded-md bg-primary text-primary-foreground">
                <ChartCandlestick aria-hidden size={21} />
            </span>
            Биржа
        </span>
    )
}
