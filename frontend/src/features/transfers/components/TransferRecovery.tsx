import { Button } from '@/shared/ui/button'
import type { TransferStatus } from '../hooks/useTransfer'
import type { TransferBody } from '../types'

export type RestoredTransfer = Readonly<{
    key: string
    body: Readonly<TransferBody>
}>

interface TransferRecoveryProps {
    restored: RestoredTransfer
    status: TransferStatus
    message: string
    symbol?: string | null
    storageError: string
    onRetry: () => void
}

const directionLabels: Record<TransferBody['direction'], string> = {
    DEPOSIT: 'Пополнение',
    WITHDRAW: 'Вывод',
}

const restoredWarning = 'Перевод мог быть уже проведён. Проверьте результат перед повтором.'

export function TransferRecovery({
    restored,
    status,
    message,
    symbol,
    storageError,
    onRetry,
}: TransferRecoveryProps) {
    const { key, body } = restored
    const pending = status === 'pending'
    const final = status === 'success' || status === 'error'
    const retryDisabled = pending || storageError !== ''
    const assetLabel = symbol || body.asset_id

    return (
        <div
            role="region"
            aria-label="Восстановление перевода"
            aria-busy={pending}
            className="space-y-2 rounded-md border bg-card p-4 text-sm wrap-anywhere"
        >
            {!final && (
                <p role="alert" className="text-warning">
                    {restoredWarning}
                </p>
            )}
            <dl className="space-y-1">
                <div className="flex justify-between gap-2">
                    <dt className="text-muted-foreground">Направление</dt>
                    <dd>{directionLabels[body.direction]}</dd>
                </div>
                <div className="flex justify-between gap-2">
                    <dt className="text-muted-foreground">Актив</dt>
                    <dd>{assetLabel}</dd>
                </div>
                <div className="flex justify-between gap-2">
                    <dt className="text-muted-foreground">Сумма</dt>
                    <dd className="font-mono">
                        {body.amount} {assetLabel}
                    </dd>
                </div>
                <div className="flex justify-between gap-2">
                    <dt className="text-muted-foreground">Ключ</dt>
                    <dd className="font-mono">{key}</dd>
                </div>
            </dl>
            {pending && (
                <p role="status" className="text-muted-foreground">
                    Отправка…
                </p>
            )}
            {status === 'unknown' && message !== '' && <p className="text-warning">{message}</p>}
            {status === 'success' && message !== '' && <p role="status">{message}</p>}
            {status === 'error' && message !== '' && (
                <p role="alert" className="text-destructive">
                    {message}
                </p>
            )}
            {!final && (
                <Button type="button" size="sm" disabled={retryDisabled} onClick={onRetry}>
                    Повторить ту же операцию
                </Button>
            )}
        </div>
    )
}

interface TransferStorageErrorProps {
    message: string
    onRecheck: () => void
}

export function TransferStorageError({ message, onRecheck }: TransferStorageErrorProps) {
    return (
        <div
            role="alert"
            className="flex flex-wrap items-center gap-2 text-sm wrap-anywhere text-destructive"
        >
            <span>{message}</span>
            <Button type="button" size="sm" variant="outline" onClick={onRecheck}>
                Проверить снова
            </Button>
        </div>
    )
}
