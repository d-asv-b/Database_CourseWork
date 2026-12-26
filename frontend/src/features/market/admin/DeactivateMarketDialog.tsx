import { useRef } from 'react'
import { AlertDialog } from 'radix-ui'
import { Button } from '@/shared/ui/button'
import { cn } from '@/shared/utils'

export interface DeactivateMarketDialogProps {
    label: string
    pending: boolean
    error: string | null
    onConfirm: () => void
    onCancel: () => void
}

export function DeactivateMarketDialog({
    label,
    pending,
    error,
    onConfirm,
    onCancel,
}: DeactivateMarketDialogProps) {
    const cancelRef = useRef<HTMLButtonElement>(null)

    function handleOpenChange(open: boolean) {
        const cancelled = !open && !pending

        if (cancelled) {
            onCancel()
        }
    }

    return (
        <AlertDialog.Root open onOpenChange={handleOpenChange}>
            <AlertDialog.Portal>
                <AlertDialog.Overlay className="fixed inset-0 z-50 bg-black/50" />
                <AlertDialog.Content
                    className={cn(
                        'fixed top-1/2 left-1/2 z-50 w-[calc(100%-2rem)] max-w-md',
                        '-translate-x-1/2 -translate-y-1/2',
                        'rounded-md border bg-card p-4 text-card-foreground shadow-lg',
                    )}
                    onOpenAutoFocus={(event) => {
                        event.preventDefault()
                        cancelRef.current?.focus()
                    }}
                >
                    <AlertDialog.Title className="text-base font-semibold">
                        Деактивировать рынок {label}?
                    </AlertDialog.Title>
                    <AlertDialog.Description className="mt-2 text-sm text-muted-foreground">
                        Все открытые заявки рынка {label} будут отменены, а их резервы освобождены.
                        Подтверждённые сделки сохранятся. После активации рынка восстановить
                        отменённые заявки невозможно.
                    </AlertDialog.Description>
                    {error && (
                        <p role="alert" className="mt-3 text-sm wrap-anywhere text-destructive">
                            {error}
                        </p>
                    )}
                    {pending && (
                        <p role="status" className="mt-3 text-sm text-muted-foreground">
                            Деактивация…
                        </p>
                    )}
                    <div className="mt-4 flex flex-wrap justify-end gap-2">
                        <AlertDialog.Cancel asChild>
                            <Button ref={cancelRef} variant="outline" disabled={pending}>
                                Отмена
                            </Button>
                        </AlertDialog.Cancel>
                        <AlertDialog.Action asChild>
                            <Button
                                variant="destructive"
                                disabled={pending}
                                onClick={(event) => {
                                    event.preventDefault()
                                    if (!pending) {
                                        onConfirm()
                                    }
                                }}
                            >
                                Деактивировать рынок
                            </Button>
                        </AlertDialog.Action>
                    </div>
                </AlertDialog.Content>
            </AlertDialog.Portal>
        </AlertDialog.Root>
    )
}
