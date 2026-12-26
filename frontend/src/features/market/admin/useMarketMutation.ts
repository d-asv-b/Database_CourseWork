import { useLayoutEffect, useRef } from 'react'
import { useMutation, useQueryClient, type QueryKey } from '@tanstack/react-query'
import Decimal from 'decimal.js'
import { accountsKeys } from '@/features/accounts/hooks/queries'
import { useAuth } from '@/features/auth/session/useAuth'
import { marketKeys } from '@/features/market/hooks/queries'
import { ordersKeys } from '@/features/orders/hooks/queries'
import { ApiError } from '@/shared/api/error'
import type { Market, MarketCommand } from './types'

type Request = NonNullable<ReturnType<typeof useAuth>['request']>

interface MarketMutationContext {
    request: Request | null
    userId: string | null
}

interface TradingParametersInput {
    tick_size: string
    quantity_step: string
    min_quantity: string
}

const mutationTimeoutMs = 15_000
const maxId = 9223372036854775807n
const idPattern = /^[1-9]\d{0,18}$/
const decimalPattern = /^\d+(?:\.\d+)?$/
// Точное сравнение Decimal без потери значащих цифр NUMERIC(40,20).
const ExactDecimal = Decimal.clone({ precision: 80 })

function isId(value: unknown): value is string {
    return typeof value === 'string' && idPattern.test(value) && BigInt(value) <= maxId
}

function isDecimalString(value: unknown): value is string {
    return typeof value === 'string' && decimalPattern.test(value)
}

function sameDecimal(left: string, right: string) {
    return new ExactDecimal(left).eq(new ExactDecimal(right))
}

function isMarket(value: unknown): value is Market {
    if (typeof value !== 'object' || value === null) {
        return false
    }

    const market = value as Record<string, unknown>
    return (
        isId(market.id) &&
        isId(market.base_asset_id) &&
        isId(market.quote_asset_id) &&
        isDecimalString(market.tick_size) &&
        isDecimalString(market.quantity_step) &&
        isDecimalString(market.min_quantity) &&
        (market.status === 'ACTIVE' || market.status === 'INACTIVE')
    )
}

function samePair(market: Market, base: string, quote: string) {
    return market.base_asset_id === base && market.quote_asset_id === quote
}

function sameParameters(market: Market, parameters: TradingParametersInput) {
    return (
        sameDecimal(market.tick_size, parameters.tick_size) &&
        sameDecimal(market.quantity_step, parameters.quantity_step) &&
        sameDecimal(market.min_quantity, parameters.min_quantity)
    )
}

function invalid(status: number, message = 'Сервер вернул некорректные данные рынка.') {
    return new ApiError(status, 'INVALID_RESPONSE', message)
}

// 2xx подтверждает успех только если сервер вернул тот же рынок с ожидаемыми полями.
function requireMarket(value: unknown, command: MarketCommand): Market {
    const status = command.kind === 'create' ? 201 : 200
    if (!isMarket(value)) {
        throw invalid(status)
    }

    if (command.kind === 'create') {
        const expected = command.values
        if (value.status !== 'INACTIVE') {
            throw invalid(status, 'Сервер вернул рынок в неожиданном статусе.')
        }
        if (!samePair(value, expected.base_asset_id, expected.quote_asset_id)) {
            throw invalid(status, 'Сервер вернул другой рынок.')
        }
        if (!sameParameters(value, expected)) {
            throw invalid(status, 'Сервер вернул другие параметры рынка.')
        }
        return value
    }

    const original = command.market
    if (
        value.id !== original.id ||
        !samePair(value, original.base_asset_id, original.quote_asset_id)
    ) {
        throw invalid(status, 'Сервер вернул другой рынок.')
    }

    if (command.kind === 'parameters') {
        if (value.status !== 'INACTIVE' || value.status !== original.status) {
            throw invalid(status, 'Сервер вернул рынок в неожиданном статусе.')
        }
        if (!sameParameters(value, command.values)) {
            throw invalid(status, 'Сервер вернул другие параметры рынка.')
        }
        return value
    }

    if (value.status !== command.status) {
        throw invalid(status, 'Сервер вернул рынок в неожиданном статусе.')
    }
    if (!sameParameters(value, original)) {
        throw invalid(status, 'Сервер вернул другие параметры рынка.')
    }
    return value
}

function invalidationKeys(command: MarketCommand): QueryKey[] {
    const keys: QueryKey[] = [marketKeys.markets()]
    if (command.kind === 'status') {
        keys.push(marketKeys.orderBook(command.market.id), ordersKeys.all, accountsKeys.all)
    }
    return keys
}

function sameMutationSession(
    context: MarketMutationContext | undefined,
    current: MarketMutationContext,
) {
    return (
        Boolean(context?.request) &&
        current.request === context?.request &&
        current.userId === context?.userId
    )
}

// Синхронно отражаем подтверждённый рынок только в уже загруженном каталоге.
function reflectConfirmedMarket(
    cached: unknown,
    confirmed: Market,
    command: MarketCommand,
): Market[] | null {
    if (!Array.isArray(cached)) {
        return null
    }

    const items = cached as Market[]
    const exists = items.some((item) => isMarket(item) && item.id === confirmed.id)
    if (!exists && command.kind !== 'create') {
        return null
    }

    const next: Market[] = []
    let replaced = false
    for (const item of items) {
        if (isMarket(item) && item.id === confirmed.id) {
            if (!replaced) {
                next.push(confirmed)
                replaced = true
            }
            continue
        }
        next.push(item)
    }
    if (!replaced) {
        next.push(confirmed)
    }
    return next
}

export function useMarketMutation() {
    const { request, user } = useAuth()
    const cache = useQueryClient()
    const session = useRef<MarketMutationContext>({
        request,
        userId: user?.id ?? null,
    })

    useLayoutEffect(() => {
        session.current = { request, userId: user?.id ?? null }
    }, [request, user])

    return useMutation<Market, Error, MarketCommand, MarketMutationContext>({
        networkMode: 'always',
        retry: false,
        onMutate: () => ({ request, userId: user?.id ?? null }),
        mutationFn: async (command) => {
            if (!request) {
                throw new ApiError(401, 'SESSION_CLOSED', 'Нет активной сессии')
            }

            const signal = AbortSignal.timeout(mutationTimeoutMs)
            switch (command.kind) {
                case 'create': {
                    const values = command.values
                    const response = await request('POST', '/markets', {
                        body: {
                            base_asset_id: values.base_asset_id,
                            quote_asset_id: values.quote_asset_id,
                            tick_size: values.tick_size,
                            quantity_step: values.quantity_step,
                            min_quantity: values.min_quantity,
                        },
                        signal,
                    })
                    return requireMarket(response, command)
                }
                case 'parameters': {
                    if (command.market.status !== 'INACTIVE') {
                        throw new ApiError(
                            409,
                            'MARKET_ACTIVE',
                            'Параметры можно менять только у неактивного рынка.',
                        )
                    }
                    const values = command.values
                    const response = await request('PUT', '/markets/{id}/parameters', {
                        path: { id: command.market.id },
                        body: {
                            tick_size: values.tick_size,
                            quantity_step: values.quantity_step,
                            min_quantity: values.min_quantity,
                        },
                        signal,
                    })
                    return requireMarket(response, command)
                }
                case 'status': {
                    const response = await request('PUT', '/markets/{id}/status', {
                        path: { id: command.market.id },
                        body: { status: command.status },
                        signal,
                    })
                    return requireMarket(response, command)
                }
            }
        },
        onSettled: async (data, _error, command, context) => {
            if (!sameMutationSession(context, session.current)) {
                return
            }

            const keys = invalidationKeys(command)
            // Старая загрузка не должна перетереть свежие данные после инвалидации.
            await Promise.allSettled(keys.map((queryKey) => cache.cancelQueries({ queryKey })))
            if (!sameMutationSession(context, session.current)) {
                return
            }

            if (data !== undefined) {
                const cached = cache.getQueryData<unknown>(marketKeys.markets())
                const next = reflectConfirmedMarket(cached, data, command)
                if (next !== null) {
                    cache.setQueryData(marketKeys.markets(), next)
                }
            }

            // Не ждём сеть: фоновый refetch не должен блокировать завершение мутации.
            void Promise.allSettled(keys.map((queryKey) => cache.invalidateQueries({ queryKey })))
        },
    })
}
