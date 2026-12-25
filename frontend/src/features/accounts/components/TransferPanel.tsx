import { useEffect, useRef, useState } from 'react'
import { useAssets } from '@/features/market/hooks/queries'
import { Button } from '@/shared/ui/button'
import { cn } from '@/shared/utils'
import type { Account } from '../types'

export type TransferMode = 'DEPOSIT' | 'WITHDRAW'

interface TransferPanelProps {
    id: string
    mode: TransferMode
    accounts: Account[]
    initialAssetId: string
    onClose: () => void
}

interface DepositFieldsProps {
    assetId: string
    onAssetChange: (assetId: string) => void
}

interface WithdrawFieldsProps {
    accounts: Account[]
    assetId: string
    onAssetChange: (assetId: string) => void
}

const selectClass = cn(
    'w-full px-2 py-2 text-base sm:text-sm',
    'rounded-md border border-input bg-background',
    'focus-visible:border-ring',
)

function DepositFields({ assetId, onAssetChange }: DepositFieldsProps) {
    const assets = useAssets()
    const [retrying, setRetrying] = useState(false)
    const missingAssets = (assets.isError && !assets.data) || retrying
    const staleAssets = assets.isError && Boolean(assets.data)
    const busy = assets.isFetching || retrying

    const catalogSettled = assets.isSuccess && assets.fetchStatus === 'idle'

    useEffect(() => {
        if (!catalogSettled || !assets.data || assetId === '') {
            return
        }
        const exists = assets.data.some((asset) => asset.id === assetId)
        if (!exists) {
            onAssetChange('')
        }
    }, [catalogSettled, assets.data, assetId, onAssetChange])

    async function retryAssets() {
        setRetrying(true)
        try {
            await assets.refetch()
        } finally {
            setRetrying(false)
        }
    }

    if (missingAssets) {
        return (
            <div role="alert" className="flex flex-wrap items-center gap-2 text-sm text-warning">
                Не удалось загрузить активы
                <Button
                    size="sm"
                    variant="outline"
                    disabled={busy}
                    onClick={() => void retryAssets()}
                >
                    {busy ? 'Загрузка…' : 'Повторить'}
                </Button>
            </div>
        )
    }

    if (!assets.data) {
        return (
            <p role="status" className="text-sm text-muted-foreground">
                Загрузка активов…
            </p>
        )
    }

    if (assets.data.length === 0) {
        return (
            <p role="status" className="text-sm text-muted-foreground">
                Нет доступных активов
            </p>
        )
    }

    return (
        <div className="space-y-2">
            <label className="block space-y-1">
                <span className="block text-sm text-muted-foreground">Актив</span>
                <select
                    aria-label="Актив"
                    className={selectClass}
                    value={assetId}
                    onChange={(event) => onAssetChange(event.target.value)}
                >
                    <option value="">Выберите актив</option>
                    {assets.data.map((asset) => (
                        <option key={asset.id} value={asset.id}>
                            {asset.symbol} — {asset.name}
                        </option>
                    ))}
                </select>
            </label>
            {staleAssets && (
                <p role="alert" className="text-xs text-warning">
                    Не удалось обновить список активов. Показаны последние известные данные.
                </p>
            )}
        </div>
    )
}

function WithdrawFields({ accounts, assetId, onAssetChange }: WithdrawFieldsProps) {
    useEffect(() => {
        if (assetId === '') {
            return
        }
        const exists = accounts.some((account) => account.asset_id === assetId)
        if (!exists) {
            onAssetChange('')
        }
    }, [accounts, assetId, onAssetChange])

    if (accounts.length === 0) {
        return (
            <p role="status" className="text-sm text-muted-foreground">
                Нет счетов для вывода
            </p>
        )
    }

    return (
        <label className="block space-y-1">
            <span className="block text-sm text-muted-foreground">Счёт</span>
            <select
                aria-label="Счёт"
                className={selectClass}
                value={assetId}
                onChange={(event) => onAssetChange(event.target.value)}
            >
                <option value="">Выберите счёт</option>
                {accounts.map((account) => (
                    <option key={account.id} value={account.asset_id}>
                        {account.symbol}
                    </option>
                ))}
            </select>
        </label>
    )
}

export function TransferPanel({ id, mode, accounts, initialAssetId, onClose }: TransferPanelProps) {
    const [assetId, setAssetId] = useState(initialAssetId)
    const panelRef = useRef<HTMLElement>(null)
    const deposit = mode === 'DEPOSIT'
    const heading = deposit ? 'Пополнение' : 'Вывод'

    useEffect(() => {
        const panel = panelRef.current
        if (!panel) {
            return
        }
        panel.scrollIntoView?.({ block: 'nearest' })
        panel.focus({ preventScroll: true })
    }, [])

    return (
        <section
            ref={panelRef}
            id={id}
            tabIndex={-1}
            aria-label={heading}
            className="rounded-md border bg-card p-3 outline-none"
        >
            <div className="flex items-center justify-between gap-2">
                <h2>{heading}</h2>
                <Button size="sm" variant="ghost" onClick={onClose}>
                    Закрыть
                </Button>
            </div>
            <div className="mt-2 max-w-md">
                {deposit ? (
                    <DepositFields assetId={assetId} onAssetChange={setAssetId} />
                ) : (
                    <WithdrawFields
                        accounts={accounts}
                        assetId={assetId}
                        onAssetChange={setAssetId}
                    />
                )}
                <p className="mt-2 text-xs text-muted-foreground">
                    Отправка операции появится позже — сейчас доступен только выбор актива.
                </p>
            </div>
        </section>
    )
}
