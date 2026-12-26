import type { UseFormReturn } from 'react-hook-form'
import type { Account } from '@/features/accounts/types'
import { Button } from '@/shared/ui/button'
import { cn } from '@/shared/utils'
import { formatDecimal } from '@/shared/utils/decimal'
import type { TransferDraft } from '../hooks/useTransferForm'
import { FieldError } from './FieldError'

const selectClass = cn(
    'w-full px-2 py-2 text-base sm:text-sm',
    'rounded-md border border-input bg-background',
    'focus-visible:border-ring',
)

interface WithdrawAccountFieldProps {
    form: UseFormReturn<TransferDraft>
    accounts: Account[]
    selectedAssetId: string
    onMax: (available: string) => void
}

export function WithdrawAccountField({
    form,
    accounts,
    selectedAssetId,
    onMax,
}: WithdrawAccountFieldProps) {
    const error = form.formState.errors.asset_id?.message
    const errorId = 'wallet-account-error'
    const account = accounts.find((item) => item.asset_id === selectedAssetId)
    const field = form.register('asset_id')

    if (accounts.length === 0) {
        return (
            <p role="status" className="text-sm text-muted-foreground">
                Нет счетов для вывода
            </p>
        )
    }

    return (
        <div className="space-y-2">
            <label className="block space-y-1">
                <span className="block text-sm text-muted-foreground">Счёт</span>
                <select
                    {...field}
                    aria-label="Счёт"
                    className={selectClass}
                    value={selectedAssetId}
                    aria-invalid={Boolean(error)}
                    aria-describedby={error ? errorId : undefined}
                >
                    <option value="">Выберите счёт</option>
                    {accounts.map((item) => (
                        <option key={item.id} value={item.asset_id}>
                            {item.symbol}
                        </option>
                    ))}
                </select>
                {error && <FieldError id={errorId} message={error} />}
            </label>
            <div className="flex items-center justify-between gap-2 text-xs">
                <span className="text-muted-foreground">Доступно</span>
                <span className="flex items-center gap-2">
                    <span className="font-mono wrap-anywhere">
                        {account ? `${formatDecimal(account.available)} ${account.symbol}` : '—'}
                    </span>
                    <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={!account}
                        onClick={() => {
                            if (account) {
                                onMax(account.available)
                            }
                        }}
                    >
                        Максимум
                    </Button>
                </span>
            </div>
        </div>
    )
}
