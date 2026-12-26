import { useState, type ReactNode } from 'react'
import { Button } from '@/shared/ui/button'
import { formatDecimal } from '@/shared/utils/decimal'
import type { Transfer } from '../types'
import { formatTransferTime, transferDirectionLabel, transferStatusLabel } from '../historyDisplay'

interface TransferDetailsProps {
    id: string
    transfer: Transfer
    symbol: string
}

type CopyState = 'idle' | 'copied' | 'failed'

function Detail({ label, children }: { label: string; children: ReactNode }) {
    return (
        <div className="min-w-0">
            <dt className="text-xs text-muted-foreground">{label}</dt>
            <dd className="min-w-0 font-mono wrap-anywhere">{children}</dd>
        </div>
    )
}

export function TransferDetails({ id, transfer, symbol }: TransferDetailsProps) {
    const [copyState, setCopyState] = useState<CopyState>('idle')
    const completedAt = transfer.completed_at

    async function copyKey() {
        try {
            if (!navigator.clipboard?.writeText) {
                throw new Error('Clipboard API недоступен')
            }

            await navigator.clipboard.writeText(transfer.request_key)
            setCopyState('copied')
        } catch {
            setCopyState('failed')
        }
    }

    return (
        <section
            id={id}
            aria-label={`Детали перевода ${transfer.id}`}
            className="min-w-0 space-y-3 rounded-md border bg-background/50 p-3 text-xs"
        >
            <dl className="grid min-w-0 gap-x-4 gap-y-2 sm:grid-cols-2 lg:grid-cols-4">
                <Detail label="ID">{transfer.id}</Detail>
                <Detail label="ID счёта">{transfer.account_id}</Detail>
                <Detail label="Актив">{symbol}</Detail>
                <Detail label="Направление">{transferDirectionLabel(transfer.direction)}</Detail>
                <Detail label="Сумма">{formatDecimal(transfer.amount)}</Detail>
                <Detail label="Статус">{transferStatusLabel(transfer.status)}</Detail>
                <Detail label="Создан">
                    <time dateTime={transfer.created_at}>
                        {formatTransferTime(transfer.created_at)}
                    </time>
                </Detail>
                <Detail label="Завершён">
                    {completedAt ? (
                        <time dateTime={completedAt}>{formatTransferTime(completedAt)}</time>
                    ) : (
                        '—'
                    )}
                </Detail>
            </dl>
            <div className="min-w-0 space-y-1">
                <p className="text-xs text-muted-foreground">Ключ запроса</p>
                <div className="flex min-w-0 flex-wrap items-start gap-2">
                    <code className="min-w-0 flex-1 font-mono wrap-anywhere">
                        {transfer.request_key}
                    </code>
                    <Button
                        type="button"
                        size="xs"
                        variant="outline"
                        onClick={() => void copyKey()}
                    >
                        Скопировать ключ
                    </Button>
                </div>
                {copyState === 'copied' && (
                    <p role="status" className="text-success">
                        Ключ скопирован
                    </p>
                )}
                {copyState === 'failed' && (
                    <p role="alert" className="wrap-anywhere text-destructive">
                        Не удалось скопировать ключ
                    </p>
                )}
            </div>
        </section>
    )
}
