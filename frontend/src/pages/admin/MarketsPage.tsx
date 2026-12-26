import { useEffect, useRef, useState } from 'react'
import { DeactivateMarketDialog } from '@/features/market/admin/DeactivateMarketDialog'
import { marketErrorMessage } from '@/features/market/admin/errors'
import { MARKET_FORM_ID, MarketForm } from '@/features/market/admin/MarketForm'
import { MarketList, marketLabel } from '@/features/market/admin/MarketList'
import type { Market, NewMarket } from '@/features/market/admin/types'
import { useMarketMutation } from '@/features/market/admin/useMarketMutation'
import { useAssets, useMarkets } from '@/features/market/hooks/queries'
import { useRetry } from '@/shared/hooks/useRetry'
import { Button } from '@/shared/ui/button'

type FormTarget = { kind: 'create' } | { kind: 'edit'; marketId: string }

function activeTrigger(): HTMLElement | null {
    const focused = document.activeElement

    return focused instanceof HTMLElement ? focused : null
}

export function MarketsPage() {
    const markets = useMarkets()
    const assets = useAssets()
    const mutation = useMarketMutation()
    const [formTarget, setFormTarget] = useState<FormTarget | null>(null)
    const [deactivateId, setDeactivateId] = useState<string | null>(null)
    const [notice, setNotice] = useState('')
    const [locked, setLocked] = useState(false)
    const returnFocus = useRef<HTMLElement | null>(null)
    const headingRef = useRef<HTMLHeadingElement>(null)
    // Синхронная блокировка не даёт запустить вторую мутацию до перерисовки состояния.
    const lock = useRef(false)
    const { reset: resetMutation } = mutation

    const retry = useRetry(async () => {
        await Promise.all([markets.refetch(), assets.refetch()])
    })

    const data = markets.data
    const assetList = assets.data
    const assetsReady = assetList ?? []
    const pending = mutation.isPending || locked
    const retrying = retry.retrying
    const loading = markets.isPending || assets.isPending
    const queryError = markets.isError || assets.isError
    const busyQueries = markets.isFetching || assets.isFetching || retrying
    const missingData = (!data || !assetList) && (queryError || retrying)
    const stale = queryError && Boolean(data) && Boolean(assetList)

    const editingMarket =
        formTarget?.kind === 'edit' && data
            ? (data.find((market) => market.id === formTarget.marketId) ?? null)
            : null
    const formStale =
        formTarget?.kind === 'edit' &&
        data !== undefined &&
        (editingMarket === null || editingMarket.status !== 'INACTIVE')

    const deactivateMarket =
        deactivateId !== null && data
            ? (data.find((market) => market.id === deactivateId) ?? null)
            : null
    const deactivateStale =
        deactivateId !== null &&
        data !== undefined &&
        (deactivateMarket === null || deactivateMarket.status !== 'ACTIVE')

    // Устаревшую цель очищаем окончательно, чтобы она не всплыла при возврате статуса.
    // Ошибку мутации не сбрасываем: 409 должен оставаться видимым на странице.
    if (!pending && formStale && formTarget !== null) {
        setFormTarget(null)
    }
    if (!pending && deactivateStale && deactivateId !== null) {
        setDeactivateId(null)
    }

    const formOpen =
        formTarget !== null &&
        (formTarget.kind === 'create' || editingMarket !== null) &&
        (!formStale || pending)
    const dialogOpen =
        deactivateId !== null && deactivateMarket !== null && (!deactivateStale || pending)
    const controlsDisabled = pending || formOpen || dialogOpen
    const createDisabled = controlsDisabled || assetList === undefined
    let activeOverlay: 'form' | 'dialog' | null = null
    if (formOpen) {
        activeOverlay = 'form'
    } else if (dialogOpen) {
        activeOverlay = 'dialog'
    }

    useEffect(() => {
        if (activeOverlay !== null || !returnFocus.current) {
            return
        }

        const trigger = returnFocus.current
        returnFocus.current = null
        if (trigger.isConnected) {
            trigger.focus()
        } else {
            headingRef.current?.focus()
        }
    }, [activeOverlay])

    function clearFeedback() {
        resetMutation()
        setNotice('')
    }

    function openForm(target: FormTarget) {
        if (pending || formOpen || dialogOpen) {
            return
        }

        clearFeedback()
        returnFocus.current = activeTrigger()
        setDeactivateId(null)
        setFormTarget(target)
    }

    function openCreate() {
        openForm({ kind: 'create' })
    }

    function openEdit(market: Market) {
        if (market.status !== 'INACTIVE') {
            return
        }

        openForm({ kind: 'edit', marketId: market.id })
    }

    function closeForm() {
        if (pending) {
            return
        }

        resetMutation()
        setFormTarget(null)
    }

    async function submit(values: NewMarket) {
        if (pending || !formOpen) {
            return
        }

        const market = formTarget?.kind === 'edit' ? editingMarket : null
        const editingInvalid =
            formTarget?.kind === 'edit' && (!market || market.status !== 'INACTIVE')
        if (editingInvalid) {
            return
        }

        clearFeedback()
        lock.current = true
        setLocked(true)

        try {
            const saved = market
                ? await mutation.mutateAsync({ kind: 'parameters', market, values })
                : await mutation.mutateAsync({ kind: 'create', values })
            const label = marketLabel(saved, assetsReady)
            setFormTarget(null)
            setNotice(market ? `Рынок ${label} сохранён` : `Рынок ${label} создан`)
        } catch {
            // Текст ошибки берём из состояния мутации, введённые данные остаются в форме.
        } finally {
            lock.current = false
            setLocked(false)
        }
    }

    function openDeactivate(market: Market) {
        if (pending || formOpen || dialogOpen || market.status !== 'ACTIVE') {
            return
        }

        clearFeedback()
        returnFocus.current = activeTrigger()
        setFormTarget(null)
        setDeactivateId(market.id)
    }

    function cancelDeactivate() {
        if (pending) {
            return
        }

        resetMutation()
        setDeactivateId(null)
    }

    async function activate(market: Market) {
        if (pending || formOpen || dialogOpen || market.status !== 'INACTIVE') {
            return
        }

        clearFeedback()
        setFormTarget(null)
        setDeactivateId(null)
        lock.current = true
        setLocked(true)

        try {
            const saved = await mutation.mutateAsync({
                kind: 'status',
                market,
                status: 'ACTIVE',
            })
            setNotice(`Рынок ${marketLabel(saved, assetsReady)} активирован`)
        } catch {
            // Ошибка остаётся видимой на странице, повтор не запускается автоматически.
        } finally {
            lock.current = false
            setLocked(false)
        }
    }

    async function confirmDeactivate() {
        if (pending || !dialogOpen || !deactivateMarket) {
            return
        }

        if (deactivateMarket.status !== 'ACTIVE') {
            return
        }

        clearFeedback()
        lock.current = true
        setLocked(true)

        try {
            const saved = await mutation.mutateAsync({
                kind: 'status',
                market: deactivateMarket,
                status: 'INACTIVE',
            })
            setDeactivateId(null)
            setNotice(`Рынок ${marketLabel(saved, assetsReady)} деактивирован`)
        } catch {
            // Диалог остаётся открытым с текстом ошибки, повтор только по действию пользователя.
        } finally {
            lock.current = false
            setLocked(false)
        }
    }

    function handleToggle(market: Market) {
        if (pending) {
            return
        }

        if (market.status === 'ACTIVE') {
            openDeactivate(market)
            return
        }

        void activate(market)
    }

    const formMarket = formTarget?.kind === 'edit' ? editingMarket : null
    const creating = formOpen && formTarget?.kind === 'create'
    const formKey = formTarget?.kind === 'edit' ? formTarget.marketId : 'new'
    const formError = mutation.error && formOpen ? marketErrorMessage(mutation.error) : null
    const dialogError = mutation.error && dialogOpen ? marketErrorMessage(mutation.error) : null
    const pageError =
        mutation.error && !formOpen && !dialogOpen ? marketErrorMessage(mutation.error) : null

    return (
        <section className="mx-auto max-w-5xl space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
                <h2 ref={headingRef} tabIndex={-1}>
                    Рынки
                </h2>
                <Button
                    disabled={createDisabled}
                    aria-expanded={creating}
                    aria-controls={creating ? MARKET_FORM_ID : undefined}
                    onClick={openCreate}
                >
                    Создать рынок
                </Button>
            </div>
            {notice !== '' && (
                <p role="status" className="text-sm wrap-anywhere">
                    {notice}
                </p>
            )}
            {pageError && (
                <p role="alert" className="text-sm wrap-anywhere text-destructive">
                    {pageError}
                </p>
            )}
            {formOpen && (
                <MarketForm
                    key={formKey}
                    assets={assetsReady}
                    market={formMarket}
                    pending={pending}
                    error={formError}
                    onSubmit={submit}
                    onCancel={closeForm}
                />
            )}
            {dialogOpen && deactivateMarket !== null && (
                <DeactivateMarketDialog
                    label={marketLabel(deactivateMarket, assetsReady)}
                    pending={pending}
                    error={dialogError}
                    onConfirm={() => void confirmDeactivate()}
                    onCancel={cancelDeactivate}
                />
            )}
            {loading && (
                <p role="status" className="text-sm text-muted-foreground">
                    Загрузка рынков…
                </p>
            )}
            {missingData && (
                <div
                    role="alert"
                    className="flex flex-wrap items-center gap-2 text-sm text-warning"
                >
                    Не удалось загрузить рынки
                    <Button
                        size="sm"
                        variant="outline"
                        disabled={busyQueries}
                        onClick={() => void retry.retry()}
                    >
                        {busyQueries ? 'Загрузка…' : 'Повторить'}
                    </Button>
                </div>
            )}
            {stale && (
                <div
                    role="alert"
                    className="flex flex-wrap items-center gap-2 text-sm text-warning"
                >
                    Не удалось обновить рынки. Показаны последние известные данные.
                    <Button
                        size="sm"
                        variant="outline"
                        disabled={busyQueries}
                        onClick={() => void retry.retry()}
                    >
                        {busyQueries ? 'Загрузка…' : 'Повторить'}
                    </Button>
                </div>
            )}
            {data && assetList && data.length === 0 && (
                <div className="space-y-2 rounded-md border bg-card p-4">
                    <p>В справочнике пока нет рынков</p>
                    <p className="text-sm text-muted-foreground">
                        Создайте первый рынок, чтобы добавить его в справочник.
                    </p>
                </div>
            )}
            {data && assetList && data.length > 0 && (
                <MarketList
                    markets={data}
                    assets={assetList}
                    disabled={controlsDisabled}
                    onEdit={openEdit}
                    onToggle={handleToggle}
                />
            )}
        </section>
    )
}
