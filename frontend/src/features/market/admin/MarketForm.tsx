import { zodResolver } from '@hookform/resolvers/zod'
import { useEffect, useId, type ComponentProps, type ReactNode } from 'react'
import { useForm } from 'react-hook-form'
import { z } from 'zod'
import { Button } from '@/shared/ui/button'
import { Input } from '@/shared/ui/input'
import { cn } from '@/shared/utils'
import { createMarketSchema } from './schemas'
import type { Asset, Market, NewMarket } from './types'

export const MARKET_FORM_ID = 'market-form'

type MarketDraft = z.input<ReturnType<typeof createMarketSchema>>

const selectClassName = cn(
    'h-10 w-full px-3',
    'rounded-md border border-input bg-background',
    'text-base sm:text-sm',
    'focus-visible:border-ring aria-invalid:border-destructive',
    'disabled:cursor-not-allowed disabled:opacity-60',
)

interface MarketFieldProps extends ComponentProps<typeof Input> {
    id: string
    label: string
    error?: string
}

function MarketField({ id, label, error, ...props }: MarketFieldProps) {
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

interface MarketSelectProps extends ComponentProps<'select'> {
    id: string
    label: string
    error?: string
    children: ReactNode
}

function MarketSelect({ id, label, error, className, children, ...props }: MarketSelectProps) {
    return (
        <div className="grid gap-1.5">
            <label className="text-sm font-medium" htmlFor={id}>
                {label}
            </label>
            <select
                {...props}
                id={id}
                className={cn(selectClassName, className)}
                aria-invalid={!!error}
                aria-describedby={error ? `${id}-error` : undefined}
            >
                {children}
            </select>
            {error && (
                <p id={`${id}-error`} className="text-sm wrap-anywhere text-destructive">
                    {error}
                </p>
            )}
        </div>
    )
}

function assetSymbol(assets: readonly Asset[], id: string) {
    const asset = assets.find((item) => item.id === id)

    return asset ? asset.symbol : id
}

function editMarketSchema(
    schema: ReturnType<typeof createMarketSchema>,
    market: Market,
): z.ZodType<NewMarket, MarketDraft> {
    const pair = {
        base_asset_id: market.base_asset_id,
        quote_asset_id: market.quote_asset_id,
    }

    // В режиме изменения пара активов неизменяема: значения из формы заменяются парой из market.
    return z.preprocess((values) => {
        if (typeof values !== 'object' || values === null) {
            return values
        }

        return { ...values, ...pair }
    }, schema) as z.ZodType<NewMarket, MarketDraft>
}

export interface MarketFormProps {
    assets: readonly Asset[]
    market: Market | null
    pending: boolean
    error: string | null
    onSubmit: (values: NewMarket) => Promise<void>
    onCancel: () => void
}

export function MarketForm({
    assets,
    market,
    pending,
    error,
    onSubmit,
    onCancel,
}: MarketFormProps) {
    const baseId = useId()
    const editing = market !== null
    const baseSchema = createMarketSchema(assets)
    const schema = market ? editMarketSchema(baseSchema, market) : baseSchema
    const {
        register,
        handleSubmit,
        setFocus,
        formState: { errors },
    } = useForm<MarketDraft, unknown, NewMarket>({
        resolver: zodResolver(schema),
        defaultValues: market
            ? {
                  base_asset_id: market.base_asset_id,
                  quote_asset_id: market.quote_asset_id,
                  tick_size: market.tick_size,
                  quantity_step: market.quantity_step,
                  min_quantity: market.min_quantity,
              }
            : {
                  base_asset_id: '',
                  quote_asset_id: '',
                  tick_size: '',
                  quantity_step: '',
                  min_quantity: '',
              },
    })

    useEffect(() => {
        setFocus(editing ? 'tick_size' : 'base_asset_id')
    }, [editing, setFocus])

    const submit = handleSubmit(async (values) => {
        if (pending) {
            return
        }

        const payload: NewMarket = market
            ? {
                  ...values,
                  base_asset_id: market.base_asset_id,
                  quote_asset_id: market.quote_asset_id,
              }
            : values

        await onSubmit(payload)
    })

    function cancel() {
        if (pending) {
            return
        }

        onCancel()
    }

    const baseSymbol = market ? assetSymbol(assets, market.base_asset_id) : ''
    const quoteSymbol = market ? assetSymbol(assets, market.quote_asset_id) : ''
    const title = market ? `Изменение рынка ${baseSymbol}/${quoteSymbol}` : 'Новый рынок'
    const immutabilityClass = editing ? 'bg-muted text-muted-foreground' : undefined

    return (
        <form
            id={MARKET_FORM_ID}
            aria-label={title}
            noValidate
            className="space-y-3 rounded-md border bg-card p-4"
            onSubmit={(event) => void submit(event)}
        >
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                <MarketSelect
                    id={`${baseId}-base`}
                    label="Базовый актив"
                    disabled={editing || pending}
                    className={immutabilityClass}
                    error={errors.base_asset_id?.message}
                    {...register('base_asset_id')}
                >
                    {!editing && <option value="">Выберите актив</option>}
                    {market ? (
                        <option value={market.base_asset_id}>{baseSymbol}</option>
                    ) : (
                        assets.map((asset) => (
                            <option key={asset.id} value={asset.id}>
                                {asset.symbol}
                            </option>
                        ))
                    )}
                </MarketSelect>
                <MarketSelect
                    id={`${baseId}-quote`}
                    label="Котируемый актив"
                    disabled={editing || pending}
                    className={immutabilityClass}
                    error={errors.quote_asset_id?.message}
                    {...register('quote_asset_id')}
                >
                    {!editing && <option value="">Выберите актив</option>}
                    {market ? (
                        <option value={market.quote_asset_id}>{quoteSymbol}</option>
                    ) : (
                        assets.map((asset) => (
                            <option key={asset.id} value={asset.id}>
                                {asset.symbol}
                            </option>
                        ))
                    )}
                </MarketSelect>
                <MarketField
                    id={`${baseId}-tick-size`}
                    label="Шаг цены"
                    inputMode="decimal"
                    autoComplete="off"
                    disabled={pending}
                    error={errors.tick_size?.message}
                    {...register('tick_size')}
                />
                <MarketField
                    id={`${baseId}-quantity-step`}
                    label="Шаг количества"
                    inputMode="decimal"
                    autoComplete="off"
                    disabled={pending}
                    error={errors.quantity_step?.message}
                    {...register('quantity_step')}
                />
                <MarketField
                    id={`${baseId}-min-quantity`}
                    label="Минимальное количество"
                    inputMode="decimal"
                    autoComplete="off"
                    disabled={pending}
                    error={errors.min_quantity?.message}
                    {...register('min_quantity')}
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
                <Button type="button" variant="outline" disabled={pending} onClick={cancel}>
                    Отмена
                </Button>
            </div>
        </form>
    )
}
