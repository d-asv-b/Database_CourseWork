import { zodResolver } from '@hookform/resolvers/zod'
import { useEffect, useId, type ComponentProps } from 'react'
import { useForm } from 'react-hook-form'
import type { z } from 'zod'
import { assetEditSchema, assetSchema } from '@/features/assets/schemas'
import type { Asset, NewAsset } from '@/features/assets/types'
import { Button } from '@/shared/ui/button'
import { Input } from '@/shared/ui/input'

export const ASSET_FORM_ID = 'asset-form'

type AssetDraft = z.input<ReturnType<typeof assetEditSchema>>

interface AssetFieldProps extends ComponentProps<typeof Input> {
    id: string
    label: string
    error?: string
}

function AssetField({ id, label, error, ...props }: AssetFieldProps) {
    return (
        <div className="grid gap-1.5">
            <label className="text-sm font-medium" htmlFor={id}>
                {label}
            </label>
            <Input
                {...props}
                id={id}
                aria-invalid={!!error}
                aria-describedby={error ? `${id}-error` : undefined}
            />
            {error && (
                <p id={`${id}-error`} className="text-sm wrap-anywhere text-destructive">
                    {error}
                </p>
            )}
        </div>
    )
}

export interface AssetFormProps {
    asset: Asset | null
    pending: boolean
    error: string | null
    onSubmit: (values: NewAsset) => void | Promise<void>
    onCancel: () => void
}

export function AssetForm({ asset, pending, error, onSubmit, onCancel }: AssetFormProps) {
    const baseId = useId()
    const editing = asset !== null
    const schema: z.ZodType<NewAsset, AssetDraft> = asset ? assetEditSchema(asset) : assetSchema
    const {
        register,
        handleSubmit,
        setFocus,
        formState: { errors },
    } = useForm<AssetDraft, unknown, NewAsset>({
        resolver: zodResolver(schema),
        defaultValues: asset
            ? { symbol: asset.symbol, name: asset.name, decimals: String(asset.decimals) }
            : { symbol: '', name: '', decimals: '' },
    })

    useEffect(() => {
        setFocus(editing ? 'name' : 'symbol')
    }, [editing, setFocus])

    const submit = handleSubmit(async (values) => {
        await onSubmit(values)
    })

    return (
        <form
            id={ASSET_FORM_ID}
            aria-label={editing ? `Изменение актива ${asset.symbol}` : 'Новый актив'}
            noValidate
            className="space-y-3 rounded-md border bg-card p-4"
            onSubmit={(event) => void submit(event)}
        >
            <div className="grid gap-3 sm:grid-cols-3">
                <AssetField
                    id={`${baseId}-symbol`}
                    label="Символ"
                    autoComplete="off"
                    spellCheck={false}
                    readOnly={editing}
                    disabled={pending}
                    className={editing ? 'bg-muted text-muted-foreground' : undefined}
                    error={errors.symbol?.message}
                    {...register('symbol')}
                />
                <AssetField
                    id={`${baseId}-name`}
                    label="Название"
                    autoComplete="off"
                    disabled={pending}
                    error={errors.name?.message}
                    {...register('name')}
                />
                <AssetField
                    id={`${baseId}-decimals`}
                    label="Точность"
                    inputMode="numeric"
                    autoComplete="off"
                    disabled={pending}
                    error={errors.decimals?.message}
                    {...register('decimals')}
                />
            </div>
            {error && (
                <p role="alert" className="text-sm wrap-anywhere text-destructive">
                    {error}
                </p>
            )}
            {pending && (
                <p role="status" className="text-sm text-muted-foreground">
                    Сохранение…
                </p>
            )}
            <div className="flex flex-wrap gap-2">
                <Button type="submit" disabled={pending} aria-busy={pending}>
                    Сохранить
                </Button>
                <Button type="button" variant="outline" disabled={pending} onClick={onCancel}>
                    Отмена
                </Button>
            </div>
        </form>
    )
}
