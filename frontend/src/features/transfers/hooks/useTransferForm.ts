import { zodResolver } from '@hookform/resolvers/zod'
import { useCallback, useEffect, useRef } from 'react'
import { useForm, useWatch, type Resolver, type UseFormReturn } from 'react-hook-form'
import type { Account } from '@/features/accounts/types'
import type { useAssets } from '@/features/market/hooks/queries'
import { createTransferSchema } from '../schemas'
import type { TransferMode } from '../types'
import type { TransferStatus } from './useTransfer'

export interface TransferDraft {
    asset_id: string
    amount: string
}

type AssetsQuery = ReturnType<typeof useAssets>
type CatalogAsset = NonNullable<AssetsQuery['data']>[number]

// Точность актива из каталога нужна для проверки дробной части суммы в обоих направлениях.
export function resolveDecimals(asset: { decimals?: number } | undefined) {
    if (!asset) {
        return undefined
    }

    const value = asset.decimals
    if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) {
        return undefined
    }

    return value
}

interface UseTransferFormOptions {
    mode: TransferMode
    initialAssetId: string
    accounts: Account[]
    assets: AssetsQuery
    status: TransferStatus
}

export interface TransferFormState {
    form: UseFormReturn<TransferDraft>
    deposit: boolean
    selectedAssetId: string
    selectedAsset: CatalogAsset | undefined
    account: Account | undefined
    decimals: number | undefined
    available: string | undefined
    accountFor: (assetId: string) => Account | undefined
}

export function useTransferForm({
    mode,
    initialAssetId,
    accounts,
    assets,
    status,
}: UseTransferFormOptions): TransferFormState {
    const deposit = mode === 'DEPOSIT'
    const catalogData = assets.data
    const accountFor = (assetId: string) => accounts.find((item) => item.asset_id === assetId)
    const initialAccount = deposit ? undefined : accountFor(initialAssetId)
    const initialAsset = catalogData?.find((asset) => asset.id === initialAssetId)
    const availableRef = useRef(initialAccount?.available)
    const decimalsRef = useRef(resolveDecimals(initialAsset))
    const resolver = useCallback<Resolver<TransferDraft>>(
        (values, context, options) =>
            zodResolver<TransferDraft, unknown, TransferDraft>(
                createTransferSchema(mode, availableRef.current, decimalsRef.current),
            )(values, context, options),
        [mode],
    )
    const form = useForm<TransferDraft>({
        resolver,
        defaultValues: { asset_id: initialAssetId, amount: '' },
        mode: 'onSubmit',
    })
    const watchedAssetId = useWatch({ control: form.control, name: 'asset_id' })
    const selectedAssetId = watchedAssetId ?? initialAssetId
    const account = accountFor(selectedAssetId)
    const available = deposit ? undefined : account?.available
    const selectedAsset = catalogData?.find((asset) => asset.id === selectedAssetId)
    const decimals = resolveDecimals(selectedAsset)
    const catalogSettled = assets.isSuccess && assets.fetchStatus === 'idle'

    useEffect(() => {
        availableRef.current = available
    }, [available])

    useEffect(() => {
        decimalsRef.current = decimals
    }, [decimals])

    useEffect(() => {
        if (!deposit || !catalogSettled || !catalogData || selectedAssetId === '') {
            return
        }

        const exists = catalogData.some((asset) => asset.id === selectedAssetId)
        if (!exists) {
            form.setValue('asset_id', '', { shouldValidate: false })
        }
    }, [deposit, catalogSettled, catalogData, selectedAssetId, form])

    useEffect(() => {
        if (deposit || selectedAssetId === '') {
            return
        }

        const exists = accounts.some((item) => item.asset_id === selectedAssetId)
        if (!exists) {
            form.setValue('asset_id', '', { shouldValidate: false })
        }
    }, [deposit, accounts, selectedAssetId, form])

    useEffect(() => {
        if (status === 'success') {
            form.reset({ asset_id: initialAssetId, amount: '' })
        }
    }, [status, form, initialAssetId])

    return {
        form,
        deposit,
        selectedAssetId,
        selectedAsset,
        account,
        decimals,
        available,
        accountFor,
    }
}
