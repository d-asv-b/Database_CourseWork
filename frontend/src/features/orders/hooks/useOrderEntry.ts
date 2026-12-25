import { useCallback, useEffect, useRef, useSyncExternalStore } from 'react'
import { useForm, useWatch } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { onlineManager, useMutation, useQueryClient } from '@tanstack/react-query'
import { useAuth } from '@/features/auth/session/useAuth'
import { accountsKeys, useAccounts } from '@/features/accounts/hooks/queries'
import { marketKeys } from '@/features/market/hooks/queries'
import type { MarketPair } from '@/features/market/types'
import { ApiError } from '@/shared/api/error'
import { formatDecimal } from '@/shared/utils/decimal'
import { isDefiniteRejection, orderError } from '../errors'
import {
    beginAttempt,
    clearFeedback as clearEntryFeedback,
    completeAttempt,
    createAttempt,
    dismissAttempt,
    holdAttempt,
    readEntry,
    rejectAttempt,
    releaseEntry,
    setError as setEntryError,
    subscribeEntry,
    type Attempt,
} from '../recovery'
import { ordersKeys } from './queries'
import { orderSchema, orderBody, type OrderBody, type OrderDraft } from '../schemas'

const emptyDraft: OrderDraft = {
    side: 'BUY',
    type: 'LIMIT',
    price: '',
    quantity: '',
    budget: '',
}

function draftFromBody(body: OrderBody): OrderDraft {
    return {
        side: body.side,
        type: body.order_type,
        price: body.price ?? '',
        quantity: body.quantity,
        budget: body.max_quote_amount ?? '',
    }
}

function initialDraft(attempt: Attempt | undefined, marketId: string): OrderDraft {
    if (!attempt || attempt.body.market_id !== marketId) {
        return { ...emptyDraft }
    }

    return draftFromBody(attempt.body)
}

function isConflict(error: unknown) {
    return (
        error instanceof ApiError &&
        (error.status === 409 || error.code === 'ORDER_REQUEST_CONFLICT')
    )
}

export function useOrderEntry(pair: MarketPair, stale: boolean) {
    const { market, quoteDecimals } = pair
    const { request, user } = useAuth()
    const cache = useQueryClient()
    const accounts = useAccounts()
    const locked = useRef(false)
    const mounted = useRef(true)
    const storageId = `trade.attempt.${user?.id}`
    const subscribe = useCallback(
        (listener: () => void) => subscribeEntry(storageId, listener),
        [storageId],
    )
    const read = useCallback(() => readEntry(storageId), [storageId])
    const entry = useSyncExternalStore(subscribe, read, read)
    const unresolved = entry.attempt
    const form = useForm<OrderDraft>({
        resolver: zodResolver(orderSchema(market, quoteDecimals)),
        defaultValues: initialDraft(unresolved, market.id),
    })

    const [side, type, price, quantity] = useWatch({
        control: form.control,
        name: ['side', 'type', 'price', 'quantity'],
    })

    useEffect(() => {
        mounted.current = true

        return () => {
            mounted.current = false
            releaseEntry(storageId)
        }
    }, [storageId])

    const asset = side === 'BUY' ? market.quote_asset_id : market.base_asset_id
    const available = accounts.data?.find((account) => account.asset_id === asset)?.available
    const balance = accounts.isError || !accounts.data ? null : (available ?? '0')

    const placement = useMutation({
        networkMode: 'always',
        retry: false,
        mutationFn: (body: OrderBody) => {
            if (!request) {
                throw new Error('Нет активной сессии')
            }

            return request('POST', '/orders', {
                body,
                signal: AbortSignal.timeout(15000),
            })
        },
    })

    const pending = entry.pending || form.formState.isSubmitting
    const marketReady = !stale && market.status === 'ACTIVE'
    const ready = marketReady && balance !== null && !!request
    const disabled = pending || !ready
    const retryDisabled = pending || !request

    function invalidate(marketId: string) {
        for (const queryKey of [
            accountsKeys.all,
            ordersKeys.all,
            marketKeys.orderBook(marketId),
            marketKeys.recentTrades(marketId),
            marketKeys.marketCandles(marketId),
        ]) {
            void cache.invalidateQueries({ queryKey })
        }
    }

    function clearFeedback() {
        const current = readEntry(storageId)
        if (!current.attempt && !current.pending) {
            clearEntryFeedback(storageId)
        }
    }

    function selectPrice(value: string) {
        if (locked.current || pending) {
            return
        }

        form.setValue('type', 'LIMIT')
        form.setValue('price', formatDecimal(value), { shouldDirty: true })
        form.clearErrors(['price', 'budget'])
        clearFeedback()
    }

    function dismiss() {
        const current = readEntry(storageId)
        if (!current.attempt || locked.current || current.pending) {
            return
        }

        dismissAttempt(storageId, current.attempt.key)
    }

    async function send(draft: OrderDraft | undefined, previous?: Attempt) {
        const current = readEntry(storageId)
        if (locked.current || current.pending) {
            return
        }

        if (!request) {
            setEntryError(storageId, 'Нет активной сессии')
            return
        }

        if (!previous && (!draft || !ready)) {
            return
        }

        clearEntryFeedback(storageId)

        if (!onlineManager.isOnline() || !navigator.onLine) {
            setEntryError(storageId, 'Нет подключения к сети. Заявка не отправлена.')
            return
        }

        let attempt: Attempt
        if (previous) {
            attempt = previous
        } else {
            try {
                const key = crypto.randomUUID()
                const body = orderBody(market.id, draft ?? emptyDraft, key)
                attempt = createAttempt(pair, body)
            } catch {
                setEntryError(storageId, 'Не удалось создать ключ заявки. Заявка не отправлена.')
                return
            }
        }

        locked.current = true
        beginAttempt(storageId, attempt)

        try {
            const result = await placement.mutateAsync(attempt.body)
            completeAttempt(storageId, attempt.key, { order: result, pair: attempt.pair })

            if (
                mounted.current &&
                result.status !== 'REJECTED' &&
                attempt.body.market_id === market.id
            ) {
                form.reset({ ...draftFromBody(attempt.body), quantity: '', budget: '' })
            }
        } catch (cause) {
            const message = orderError(cause)

            // Отказ повтора не доказывает, что первая отправка не прошла.
            // Конфликт ключа тоже не даёт права автоматически создать новый ключ.
            if (!previous && isDefiniteRejection(cause) && !isConflict(cause)) {
                rejectAttempt(storageId, attempt.key, message)
            } else {
                holdAttempt(storageId, attempt.key, message)
            }
        } finally {
            invalidate(attempt.body.market_id)
            locked.current = false
        }
    }

    function submit(draft: OrderDraft) {
        if (readEntry(storageId).attempt || unresolved) {
            return
        }

        return send(draft)
    }

    function retry() {
        const current = readEntry(storageId).attempt
        if (current) {
            return send(undefined, current)
        }
    }

    return {
        form,
        placement,
        submit,
        retry,
        dismiss,
        unresolved,
        error: entry.error,
        result: entry.result,
        clearFeedback,
        selectPrice,
        pending,
        disabled,
        retryDisabled,
        side,
        type,
        price,
        quantity,
        balance,
        balanceError: accounts.isError,
    }
}
