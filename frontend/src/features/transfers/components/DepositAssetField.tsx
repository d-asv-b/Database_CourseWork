import type { UseFormReturn } from 'react-hook-form'
import type { useAssets } from '@/features/market/hooks/queries'
import { useRetry } from '@/shared/hooks/useRetry'
import { Button } from '@/shared/ui/button'
import { cn } from '@/shared/utils'
import type { TransferDraft } from '../hooks/useTransferForm'
import { FieldError } from './FieldError'

type AssetsQuery = ReturnType<typeof useAssets>

const selectClass = cn(
    'w-full px-2 py-2 text-base sm:text-sm',
    'rounded-md border border-input bg-background',
    'focus-visible:border-ring',
)

interface DepositAssetFieldProps {
    form: UseFormReturn<TransferDraft>
    assets: AssetsQuery
    selectedAssetId: string
}

export function DepositAssetField({ form, assets, selectedAssetId }: DepositAssetFieldProps) {
    const retry = useRetry(assets.refetch)
    const missing = (assets.isError && !assets.data) || retry.retrying
    const stale = assets.isError && Boolean(assets.data)
    const busy = assets.isFetching || retry.retrying
    const error = form.formState.errors.asset_id?.message
    const errorId = 'wallet-asset-error'
    const field = form.register('asset_id')

    if (missing) {
        return (
            <div role="alert" className="flex flex-wrap items-center gap-2 text-sm text-warning">
                Не удалось загрузить активы
                <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={busy}
                    onClick={() => void retry.retry()}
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
                    {...field}
                    aria-label="Актив"
                    className={selectClass}
                    value={selectedAssetId}
                    aria-invalid={Boolean(error)}
                    aria-describedby={error ? errorId : undefined}
                >
                    <option value="">Выберите актив</option>
                    {assets.data.map((asset) => (
                        <option key={asset.id} value={asset.id}>
                            {asset.symbol} — {asset.name}
                        </option>
                    ))}
                </select>
                {error && <FieldError id={errorId} message={error} />}
            </label>
            {stale && (
                <p role="alert" className="text-xs text-warning">
                    Не удалось обновить список активов. Показаны последние известные данные.
                </p>
            )}
        </div>
    )
}
