import type { ReactNode } from 'react'
import { ChevronDown, ChevronUp, RotateCcw } from 'lucide-react'
import { Button } from '@/shared/ui/button'
import { cn } from '@/shared/utils'

interface OrdersPanelProps {
    collapsed: boolean
    toggle: () => void
    reset: () => void
    children: ReactNode
}

export function OrdersPanel({ collapsed, toggle, reset, children }: OrdersPanelProps) {
    return (
        <section
            className={cn(
                'flex h-full min-h-0 min-w-0 flex-col overflow-hidden',
                'rounded-md border bg-card px-3',
            )}
        >
            <div className="flex h-[42px] shrink-0 items-center gap-1">
                <h2 className="mr-auto">Мои ордера</h2>
                <Button
                    size="icon-sm"
                    variant="ghost"
                    title="Сбросить расположение"
                    aria-label="Сбросить расположение"
                    onClick={reset}
                >
                    <RotateCcw />
                </Button>
                <Button
                    size="icon-sm"
                    variant="ghost"
                    aria-expanded={!collapsed}
                    aria-label={collapsed ? 'Развернуть ордера' : 'Свернуть ордера'}
                    onClick={toggle}
                >
                    {collapsed ? <ChevronUp /> : <ChevronDown />}
                </Button>
            </div>
            <div
                aria-hidden={collapsed || undefined}
                className={cn('flex min-h-0 min-w-0 flex-1 flex-col', collapsed && 'hidden')}
                inert={collapsed}
            >
                {children}
            </div>
        </section>
    )
}
