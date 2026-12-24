import type { ComponentProps } from 'react'
import { cn } from '@/shared/utils'

export function Input({ className, ...props }: ComponentProps<'input'>) {
    return (
        <input
            className={cn(
                'h-10 w-full px-3',
                'rounded-md border border-input bg-background',
                'text-base placeholder:text-muted-foreground sm:text-sm',
                'focus-visible:border-ring aria-invalid:border-destructive',
                'disabled:cursor-not-allowed disabled:opacity-60',
                className,
            )}
            {...props}
        />
    )
}
