import { ChartCandlestick } from 'lucide-react'
import { Link } from 'react-router'

export function Brand() {
    return (
        <Link
            to="/"
            className="inline-flex items-center gap-2 rounded-md text-lg font-semibold tracking-tight"
            aria-label="Биржа — главная"
        >
            <span className="grid size-8 place-items-center rounded-md bg-primary text-primary-foreground">
                <ChartCandlestick aria-hidden size={21} />
            </span>
            Биржа
        </Link>
    )
}
