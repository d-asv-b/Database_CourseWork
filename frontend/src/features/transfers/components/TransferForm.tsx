import { useEffect, useRef, useState, type ReactNode } from 'react'
import type { Account } from '@/features/accounts/types'
import type { useAssets } from '@/features/market/hooks/queries'
import { useRetry } from '@/shared/hooks/useRetry'
import { Button } from '@/shared/ui/button'
import { Input } from '@/shared/ui/input'
import type { TransferController } from './TransferPanel'
import { resolveDecimals, useTransferForm, type TransferDraft } from '../hooks/useTransferForm'
import { createTransferSchema } from '../schemas'
import type { TransferBody, TransferMode } from '../types'
import { DepositAssetField } from './DepositAssetField'
import { FieldError } from './FieldError'
import { TransferConfirmation } from './TransferConfirmation'
import { WithdrawAccountField } from './WithdrawAccountField'

type AssetsQuery = ReturnType<typeof useAssets>

interface TransferFormProps {
    id: string
    mode: TransferMode
    accounts: Account[]
    initialAssetId: string
    transfer: TransferController
    onClose: () => void
    assets: AssetsQuery
    heading: string
}

type ConfirmationCheck =
    { ok: true; body: TransferBody } | { ok: false; field: 'asset_id' | 'amount'; message: string }

function WithdrawCatalogStatus({ assets }: { assets: AssetsQuery }) {
    const retry = useRetry(assets.refetch)
    const missing = (assets.isError && !assets.data) || retry.retrying
    const stale = assets.isError && Boolean(assets.data)
    const busy = assets.isFetching || retry.retrying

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

    if (stale) {
        return (
            <p role="alert" className="text-xs text-warning">
                Не удалось обновить список активов. Показаны последние известные данные.
            </p>
        )
    }

    return null
}

export function TransferForm({
    id,
    mode,
    heading,
    accounts,
    initialAssetId,
    transfer,
    onClose,
    assets,
}: TransferFormProps) {
    const deposit = mode === 'DEPOSIT'
    const confirmLabel = deposit ? 'Подтвердить пополнение' : 'Подтвердить вывод'
    const panelRef = useRef<HTMLElement>(null)
    const [draft, setDraft] = useState<{ body: TransferBody; symbol: string } | null>(null)
    const status = transfer.status
    const { form, selectedAssetId, selectedAsset, account, decimals, accountFor } = useTransferForm(
        {
            mode,
            initialAssetId,
            accounts,
            assets,
            status,
        },
    )
    const locked = status === 'pending' || status === 'unknown'
    const blocked = locked || transfer.restored !== null || transfer.storageError !== ''
    const catalogData = assets.data
    const catalogReady = Boolean(catalogData && catalogData.length > 0)
    const metadataReady = selectedAssetId === '' ? true : decimals !== undefined
    const canContinue =
        !account?.blocked &&
        !blocked &&
        metadataReady &&
        (deposit ? catalogReady : Boolean(account))
    const showConfirm = draft !== null && status !== 'success' && status !== 'error'
    const symbol = deposit ? selectedAsset?.symbol : account?.symbol
    const precisionMissing =
        selectedAssetId !== '' && catalogData !== undefined && decimals === undefined

    useEffect(() => {
        const panel = panelRef.current
        if (!panel) {
            return
        }

        panel.scrollIntoView?.({ block: 'nearest' })
        panel.focus({ preventScroll: true })
    }, [])

    function clearFeedback() {
        if (status === 'success' || status === 'error') {
            transfer.clear()
        }
        if (draft !== null) {
            setDraft(null)
        }
    }

    function resolveSymbol(assetId: string) {
        if (deposit) {
            return catalogData?.find((asset) => asset.id === assetId)?.symbol ?? null
        }

        return accountFor(assetId)?.symbol ?? null
    }

    function continueToConfirm(formDraft: TransferDraft) {
        const ready = metadataReady && (deposit ? catalogReady : Boolean(account))
        if (blocked || !ready) {
            return
        }

        const found = resolveSymbol(formDraft.asset_id)
        if (!found) {
            form.setError('asset_id', {
                type: 'manual',
                message: deposit
                    ? 'Актив больше недоступен. Выберите другой актив.'
                    : 'Счёт больше недоступен. Выберите другой счёт.',
            })
            return
        }

        if (status === 'success' || status === 'error') {
            transfer.clear()
        }

        const body: TransferBody = {
            asset_id: formDraft.asset_id,
            direction: mode,
            amount: formDraft.amount,
        }
        setDraft({ body, symbol: found })
    }

    function verify(body: TransferBody): ConfirmationCheck {
        const asset = catalogData?.find((item) => item.id === body.asset_id)
        if (deposit && !asset) {
            return {
                ok: false,
                field: 'asset_id',
                message: 'Актив больше недоступен. Выберите другой актив.',
            }
        }

        if (accountFor(body.asset_id)?.blocked) {
            return { ok: false, field: 'asset_id', message: 'Счёт заблокирован администратором' }
        }

        const current = deposit ? undefined : accountFor(body.asset_id)
        if (!deposit && !current) {
            return {
                ok: false,
                field: 'asset_id',
                message: 'Счёт больше недоступен. Выберите другой счёт.',
            }
        }

        const latestAvailable = deposit ? undefined : current?.available
        const latestDecimals = resolveDecimals(asset)
        if (latestDecimals === undefined) {
            return {
                ok: false,
                field: 'amount',
                message: 'Нет данных о точности выбранного актива.',
            }
        }

        const parsed = createTransferSchema(mode, latestAvailable, latestDecimals).safeParse({
            asset_id: body.asset_id,
            amount: body.amount,
        })
        if (!parsed.success) {
            const issue = parsed.error.issues[0]
            const field = issue?.path[0] === 'amount' ? 'amount' : 'asset_id'

            return {
                ok: false,
                field,
                message: issue?.message ?? 'Проверьте данные операции',
            }
        }

        return {
            ok: true,
            body: {
                asset_id: parsed.data.asset_id,
                direction: mode,
                amount: parsed.data.amount,
            },
        }
    }

    async function confirm() {
        if (!draft || blocked) {
            return
        }

        const checked = verify(draft.body)
        if (!checked.ok) {
            form.setError(checked.field, { type: 'manual', message: checked.message })
            setDraft(null)
            return
        }

        setDraft({ body: checked.body, symbol: draft.symbol })
        await transfer.submit(checked.body)
    }

    const amountError = form.formState.errors.amount?.message
    const amountId = `${id}-amount`

    let fields: ReactNode
    if (deposit) {
        fields = (
            <>
                <DepositAssetField form={form} assets={assets} selectedAssetId={selectedAssetId} />
                {precisionMissing && (
                    <p role="alert" className="text-xs text-warning">
                        Нет данных о точности выбранного актива.
                    </p>
                )}
            </>
        )
    } else {
        fields = (
            <>
                <WithdrawAccountField
                    form={form}
                    accounts={accounts}
                    selectedAssetId={selectedAssetId}
                    onMax={(value) => {
                        form.setValue('amount', value, {
                            shouldDirty: true,
                            shouldValidate: form.formState.isSubmitted,
                        })
                        clearFeedback()
                    }}
                />
                <WithdrawCatalogStatus assets={assets} />
                {precisionMissing && (
                    <p role="alert" className="text-xs text-warning">
                        Нет данных о точности выбранного актива.
                    </p>
                )}
            </>
        )
    }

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
                <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    disabled={locked}
                    onClick={() => {
                        if (!locked) {
                            onClose()
                        }
                    }}
                >
                    Закрыть
                </Button>
            </div>
            <div className="mt-2 max-w-md">
                {showConfirm && draft ? (
                    <TransferConfirmation
                        heading={heading}
                        symbol={draft.symbol}
                        amount={draft.body.amount}
                        confirmLabel={confirmLabel}
                        status={status}
                        message={transfer.message}
                        locked={blocked}
                        retryDisabled={transfer.storageError !== ''}
                        onBack={() => setDraft(null)}
                        onConfirm={() => void confirm()}
                        onRetry={() => void transfer.retry()}
                    />
                ) : (
                    <form
                        noValidate
                        onSubmit={form.handleSubmit(continueToConfirm)}
                        onChange={clearFeedback}
                        aria-busy={status === 'pending'}
                    >
                        <fieldset className="min-w-0 space-y-3" disabled={blocked}>
                            {fields}
                            <div className="space-y-1">
                                <div className="flex justify-between gap-1 text-xs text-muted-foreground">
                                    <label htmlFor={amountId}>Сумма</label>
                                    <span>{symbol ?? ''}</span>
                                </div>
                                <Input
                                    id={amountId}
                                    {...form.register('amount')}
                                    inputMode="decimal"
                                    autoComplete="off"
                                    maxLength={41}
                                    placeholder="0"
                                    className="h-9 font-mono"
                                    aria-invalid={Boolean(amountError)}
                                    aria-describedby={amountError ? `${amountId}-error` : undefined}
                                />
                                {amountError && (
                                    <FieldError id={`${amountId}-error`} message={amountError} />
                                )}
                            </div>
                            {account?.blocked && (
                                <p role="alert">Счёт заблокирован администратором</p>
                            )}
                            <Button type="submit" className="w-full" disabled={!canContinue}>
                                Продолжить
                            </Button>
                        </fieldset>
                        {status === 'error' && (
                            <p role="alert" className="mt-2 text-sm wrap-anywhere text-destructive">
                                {transfer.message}
                            </p>
                        )}
                        {status === 'success' && (
                            <p role="status" className="mt-2 text-sm wrap-anywhere">
                                {transfer.message}
                            </p>
                        )}
                    </form>
                )}
            </div>
        </section>
    )
}
