import { cn } from '@/shared/utils'
import type { OrderDraft } from '../schemas'

interface ModeProps {
    side: OrderDraft['side']
    type: OrderDraft['type']
    changeMode: (side: OrderDraft['side'], type: OrderDraft['type']) => void
}

export function OrderMode({ side, type, changeMode }: ModeProps) {
    const buy = side === 'BUY'

    return (
        <>
            <div
                role="group"
                aria-label="Направление"
                className="grid grid-cols-2 gap-1 rounded-md bg-muted p-1"
            >
                {(['BUY', 'SELL'] as const).map((value) => (
                    <button
                        key={value}
                        type="button"
                        aria-pressed={value === side}
                        onClick={() => changeMode(value, type)}
                        className={cn(
                            'rounded py-1.5 text-sm font-semibold text-muted-foreground',
                            value === side && 'bg-card shadow-sm',
                            value === side && (buy ? 'text-buy' : 'text-sell'),
                        )}
                    >
                        {value === 'BUY' ? 'Купить' : 'Продать'}
                    </button>
                ))}
            </div>
            <div role="group" aria-label="Тип заявки" className="flex gap-4 border-b">
                {(['LIMIT', 'MARKET'] as const).map((value) => (
                    <button
                        type="button"
                        key={value}
                        aria-pressed={type === value}
                        onClick={() => changeMode(side, value)}
                        className={cn(
                            'border-b-2 border-transparent pb-1.5',
                            'text-xs font-semibold text-muted-foreground',
                            'aria-pressed:border-primary aria-pressed:text-primary',
                        )}
                    >
                        {value}
                    </button>
                ))}
            </div>
        </>
    )
}
