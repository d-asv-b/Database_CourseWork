import { useEffect, useRef, useState } from 'react'
import { AssetForm, ASSET_FORM_ID } from '@/features/assets/components/AssetForm'
import { AssetList } from '@/features/assets/components/AssetList'
import { assetErrorMessage } from '@/features/assets/errors'
import { useSaveAsset } from '@/features/assets/hooks/useSaveAsset'
import type { Asset, NewAsset } from '@/features/assets/types'
import { useAssets } from '@/features/market/hooks/queries'
import { useRetry } from '@/shared/hooks/useRetry'
import { Button } from '@/shared/ui/button'

interface FormTarget {
    asset: Asset | null
}

export function AssetsPage() {
    const assets = useAssets()
    const save = useSaveAsset()
    const [target, setTarget] = useState<FormTarget | null>(null)
    const [notice, setNotice] = useState('')
    const returnFocus = useRef<HTMLElement | null>(null)
    const assetsRetry = useRetry(assets.refetch)
    const data = assets.data
    const pending = save.isPending
    const retrying = assetsRetry.retrying
    const busyAssets = assets.isFetching || retrying
    const missingData = !data && (assets.isError || retrying)
    const stale = assets.isError && Boolean(data)
    const operation = target?.asset ? 'edit' : 'create'
    const saveError = save.error ? assetErrorMessage(save.error, operation) : null

    useEffect(() => {
        if (target !== null || !returnFocus.current) {
            return
        }

        const trigger = returnFocus.current
        returnFocus.current = null
        if (trigger.isConnected) {
            trigger.focus()
        }
    }, [target])

    function openForm(asset: Asset | null, trigger: HTMLElement) {
        if (pending) {
            return
        }

        save.reset()
        setNotice('')
        returnFocus.current = trigger
        setTarget({ asset })
    }

    function closeForm() {
        if (pending) {
            return
        }

        save.reset()
        setTarget(null)
    }

    async function submit(values: NewAsset) {
        if (save.isPending || target === null) {
            return
        }

        const editing = target.asset
        save.reset()
        setNotice('')

        try {
            const saved = await save.mutateAsync({ asset: editing, values })
            setTarget(null)
            setNotice(editing ? `Актив ${saved.symbol} сохранён` : `Актив ${saved.symbol} создан`)
        } catch {
            // Текст ошибки берём из состояния мутации, введённые данные остаются в форме.
        }
    }

    const creating = target !== null && target.asset === null

    return (
        <section className="mx-auto max-w-5xl space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
                <h2>Активы</h2>
                <Button
                    disabled={pending}
                    aria-expanded={creating}
                    aria-controls={creating ? ASSET_FORM_ID : undefined}
                    onClick={(event) => openForm(null, event.currentTarget)}
                >
                    Создать актив
                </Button>
            </div>
            {notice !== '' && (
                <p role="status" className="text-sm wrap-anywhere">
                    {notice}
                </p>
            )}
            {target !== null && (
                <AssetForm
                    key={target.asset?.id ?? 'new'}
                    asset={target.asset}
                    pending={pending}
                    error={saveError}
                    onSubmit={submit}
                    onCancel={closeForm}
                />
            )}
            {assets.isPending && (
                <p role="status" className="text-sm text-muted-foreground">
                    Загрузка активов…
                </p>
            )}
            {missingData && (
                <div
                    role="alert"
                    className="flex flex-wrap items-center gap-2 text-sm text-warning"
                >
                    Не удалось загрузить активы
                    <Button
                        size="sm"
                        variant="outline"
                        disabled={busyAssets}
                        onClick={() => void assetsRetry.retry()}
                    >
                        {busyAssets ? 'Загрузка…' : 'Повторить'}
                    </Button>
                </div>
            )}
            {stale && (
                <div
                    role="alert"
                    className="flex flex-wrap items-center gap-2 text-sm text-warning"
                >
                    Не удалось обновить активы. Показаны последние известные данные.
                    <Button
                        size="sm"
                        variant="outline"
                        disabled={busyAssets}
                        onClick={() => void assetsRetry.retry()}
                    >
                        {busyAssets ? 'Загрузка…' : 'Повторить'}
                    </Button>
                </div>
            )}
            {data && data.length === 0 && (
                <div className="space-y-2 rounded-md border bg-card p-4">
                    <p>В справочнике пока нет активов</p>
                    <p className="text-sm text-muted-foreground">
                        Создайте первый актив, чтобы добавить его в справочник.
                    </p>
                </div>
            )}
            {data && data.length > 0 && (
                <AssetList
                    assets={data}
                    editingId={target?.asset?.id ?? null}
                    pending={pending}
                    onEdit={(asset, trigger) => openForm(asset, trigger)}
                />
            )}
        </section>
    )
}
