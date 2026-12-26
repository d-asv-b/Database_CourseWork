import type { TransferStatus } from '../hooks/useTransfer'
import { Button } from '@/shared/ui/button'

interface TransferConfirmationProps {
    heading: string
    symbol: string
    amount: string
    confirmLabel: string
    status: TransferStatus
    message: string
    locked: boolean
    retryDisabled: boolean
    onBack: () => void
    onConfirm: () => void
    onRetry: () => void
}

export function TransferConfirmation({
    heading,
    symbol,
    amount,
    confirmLabel,
    status,
    message,
    locked,
    retryDisabled,
    onBack,
    onConfirm,
    onRetry,
}: TransferConfirmationProps) {
    return (
        <div role="group" aria-label="Подтверждение операции" className="space-y-3">
            <dl className="space-y-1 text-sm">
                <div className="flex justify-between gap-2">
                    <dt className="text-muted-foreground">Направление</dt>
                    <dd>{heading}</dd>
                </div>
                <div className="flex justify-between gap-2">
                    <dt className="text-muted-foreground">Актив</dt>
                    <dd>{symbol}</dd>
                </div>
                <div className="flex justify-between gap-2">
                    <dt className="text-muted-foreground">Сумма</dt>
                    <dd className="font-mono wrap-anywhere">
                        {amount} {symbol}
                    </dd>
                </div>
            </dl>
            {status === 'pending' && (
                <p role="status" className="text-sm text-muted-foreground">
                    Отправка…
                </p>
            )}
            {status === 'unknown' && (
                <div className="space-y-2">
                    <p role="alert" className="text-sm wrap-anywhere text-warning">
                        {message}
                    </p>
                    <Button type="button" size="sm" disabled={retryDisabled} onClick={onRetry}>
                        Повторить ту же операцию
                    </Button>
                </div>
            )}
            {status !== 'unknown' && (
                <div className="flex flex-wrap gap-2">
                    <Button type="button" variant="outline" disabled={locked} onClick={onBack}>
                        Назад
                    </Button>
                    <Button type="button" disabled={locked} onClick={onConfirm}>
                        {status === 'pending' ? 'Отправка…' : confirmLabel}
                    </Button>
                </div>
            )}
        </div>
    )
}
