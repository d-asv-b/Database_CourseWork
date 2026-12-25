import { useRef, useState } from 'react'
import { useForm, useWatch } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { onlineManager, useMutation, useQueryClient } from '@tanstack/react-query'
import { useAuth } from '@/features/auth/session/useAuth'
import { accountsKeys, useAccounts } from '@/features/accounts/hooks/queries'
import { marketKeys } from '@/features/market/hooks/queries'
import type { MarketPair } from '@/features/market/types'
import { formatDecimal } from '@/shared/utils/decimal'
import { isDefiniteRejection, orderError } from '../errors'
import { clearAttempt, readAttempt, saveAttempt, type Attempt } from '../recovery'
import { ordersKeys } from './queries'
import { orderSchema, orderBody, type OrderBody, type OrderDraft } from '../schemas'

export function useOrderEntry({ market, quoteDecimals }: MarketPair, stale: boolean) {
    const { request, user } = useAuth()
    const cache = useQueryClient()
    const accounts = useAccounts()
    const locked = useRef(false)
    const storageId = `trade.attempt.${user?.id}.${market.id}`
    const [unresolved, setUnresolved] = useState(() => readAttempt(storageId))
    const [error, setError] = useState('')

    const form = useForm<OrderDraft>({
        resolver: zodResolver(orderSchema(market, quoteDecimals)),
        defaultValues: unresolved?.draft ?? {
            side: 'BUY',
            type: 'LIMIT',
            quantity: '',
            price: '',
            budget: '',
        },
    })

    const [side, type, price, quantity] = useWatch({
        control: form.control,
        name: ['side', 'type', 'price', 'quantity'],
    })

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

            return request('POST', '/orders', { body, signal: AbortSignal.timeout(15000) })
        },
        onSettled: () => {
            for (const queryKey of [
                accountsKeys.all,
                ordersKeys.all,
                marketKeys.orderBook(market.id),
                marketKeys.recentTrades(market.id),
                marketKeys.marketCandles(market.id),
            ]) {
                void cache.invalidateQueries({ queryKey })
            }
        },
    })

    const pending = placement.isPending || form.formState.isSubmitting
    const marketReady = !stale && market.status === 'ACTIVE'
    const ready = marketReady && balance !== null && !!request
    const disabled = pending || !ready

    function clearFeedback() {
        setError('')
        placement.reset()
    }

    function selectPrice(value: string) {
        if (locked.current || pending || unresolved) {
            return
        }

        form.setValue('type', 'LIMIT')
        form.setValue('price', formatDecimal(value), { shouldDirty: true })
        form.clearErrors(['price', 'budget'])
        clearFeedback()
    }

    function dismiss() {
        if (!unresolved || locked.current) {
            return
        }

        clearAttempt(storageId, unresolved.key)
        setUnresolved(undefined)
        form.reset({ ...unresolved.draft, quantity: '', budget: '' })
        clearFeedback()
    }

    async function send(draft: OrderDraft, previous?: Attempt) {
        if (disabled || locked.current) {
            return
        }

        clearFeedback()

        if (!onlineManager.isOnline() || !navigator.onLine) {
            setError('Нет подключения к сети. Заявка не отправлена.')
            return
        }

        let attempt: Attempt
        try {
            attempt = previous ?? { draft, key: crypto.randomUUID() }
        } catch {
            setError('Не удалось создать ключ заявки. Заявка не отправлена.')
            return
        }

        locked.current = true
        saveAttempt(storageId, attempt)

        try {
            const body = orderBody(market.id, attempt.draft, attempt.key)
            const result = await placement.mutateAsync(body)

            clearAttempt(storageId, attempt.key)
            setUnresolved(undefined)

            if (result.status !== 'REJECTED') {
                form.reset({ ...draft, quantity: '', budget: '' })
            }
        } catch (cause) {
            setError(orderError(cause))

            // Отказ повтора не доказывает, что первая отправка не прошла.
            if (!previous && isDefiniteRejection(cause)) {
                clearAttempt(storageId, attempt.key)
            } else {
                setUnresolved(attempt)
            }
        } finally {
            locked.current = false
        }
    }

    function submit(draft: OrderDraft) {
        if (!unresolved) {
            return send(draft)
        }
    }

    function retry() {
        if (unresolved) {
            return send(unresolved.draft, unresolved)
        }
    }

    return {
        form,
        placement,
        submit,
        retry,
        dismiss,
        unresolved,
        error,
        clearFeedback,
        selectPrice,
        pending,
        disabled,
        side,
        type,
        price,
        quantity,
        balance,
        balanceError: accounts.isError,
    }
}
