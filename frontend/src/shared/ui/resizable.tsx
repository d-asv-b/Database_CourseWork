import { Group, Panel, Separator, type SeparatorProps } from 'react-resizable-panels'
import { cn } from '@/shared/utils'

export { Group as ResizablePanelGroup, Panel as ResizablePanel }

export function ResizableHandle({ className, ...props }: SeparatorProps) {
    return (
        <Separator
            data-slot="resizable-handle"
            className={cn(
                'shrink-0 rounded-sm transition-colors',
                'hover:bg-primary/40 focus-visible:bg-primary/40 active:bg-primary/60',
                'aria-[orientation=horizontal]:h-2 aria-[orientation=vertical]:w-2',
                className,
            )}
            {...props}
        />
    )
}
