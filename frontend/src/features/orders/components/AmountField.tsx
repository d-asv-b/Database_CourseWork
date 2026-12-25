import type { UseFormReturn } from 'react-hook-form'
import { Input } from '@/shared/ui/input'
import { cn } from '@/shared/utils'
import type { OrderDraft } from '../schemas'

export function AmountField({
    form,
    name,
    label,
    symbol,
    hint,
}: {
    form: UseFormReturn<OrderDraft>
    name: 'price' | 'quantity' | 'budget'
    label: string
    symbol: string
    hint?: string
}) {
    const error = form.formState.errors[name]?.message
    const id = `order-${name}`

    return (
        <div className="space-y-1">
            <label
                htmlFor={id}
                className="flex justify-between gap-1 text-xs text-muted-foreground"
            >
                {label}
                <span>{symbol}</span>
            </label>
            <Input
                id={id}
                {...form.register(name)}
                inputMode="decimal"
                autoComplete="off"
                maxLength={41}
                placeholder="0"
                className="h-9 font-mono"
                aria-invalid={!!error}
                aria-describedby={error || hint ? `${id}-hint` : undefined}
            />
            {(error || hint) && (
                <p
                    id={`${id}-hint`}
                    className={cn(
                        'text-xs wrap-anywhere',
                        error ? 'text-destructive' : 'text-muted-foreground',
                    )}
                >
                    {error ?? hint}
                </p>
            )}
        </div>
    )
}
