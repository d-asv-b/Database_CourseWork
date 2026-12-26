import { useLayoutEffect, useRef } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useAuth } from '@/features/auth/session/useAuth'
import { marketKeys } from '@/features/market/hooks/queries'
import { ApiError } from '@/shared/api/error'
import type { Asset, NewAsset } from '../types'

export interface SaveAssetVariables {
    asset: Asset | null
    values: NewAsset
}

type Request = NonNullable<ReturnType<typeof useAuth>['request']>

interface SaveAssetContext {
    request: Request | null
    userId: string | null
}

const saveTimeoutMs = 15_000
const maxAssetId = 9223372036854775807n

function isAsset(value: unknown): value is Asset {
    if (typeof value !== 'object' || value === null) {
        return false
    }

    const asset = value as Record<string, unknown>
    if (
        typeof asset.id !== 'string' ||
        !/^[1-9]\d{0,18}$/.test(asset.id) ||
        BigInt(asset.id) > maxAssetId
    ) {
        return false
    }

    return (
        typeof asset.symbol === 'string' &&
        asset.symbol.length > 0 &&
        typeof asset.name === 'string' &&
        asset.name.length > 0 &&
        typeof asset.decimals === 'number' &&
        Number.isInteger(asset.decimals) &&
        asset.decimals >= 0 &&
        asset.decimals <= 20
    )
}

// Ответ 2xx подтверждает успех только если это тот же актив с сохранёнными полями.
function requireSavedAsset(value: unknown, { asset, values }: SaveAssetVariables): Asset {
    if (!isAsset(value)) {
        throw new ApiError(200, 'INVALID_RESPONSE', 'Сервер вернул некорректный актив.')
    }

    if (asset) {
        const matches =
            value.id === asset.id &&
            value.symbol === asset.symbol &&
            value.name === values.name &&
            value.decimals === values.decimals
        if (!matches) {
            throw new ApiError(200, 'INVALID_RESPONSE', 'Сервер вернул другой актив.')
        }
    } else {
        const matches =
            value.symbol === values.symbol &&
            value.name === values.name &&
            value.decimals === values.decimals
        if (!matches) {
            throw new ApiError(201, 'INVALID_RESPONSE', 'Сервер вернул другой актив.')
        }
    }

    return value
}

export function useSaveAsset() {
    const { request, user } = useAuth()
    const cache = useQueryClient()
    const session = useRef<{ request: Request | null; userId: string | null }>({
        request,
        userId: user?.id ?? null,
    })

    useLayoutEffect(() => {
        session.current = { request, userId: user?.id ?? null }
    }, [request, user])

    return useMutation<Asset, Error, SaveAssetVariables, SaveAssetContext>({
        networkMode: 'always',
        retry: false,
        onMutate: () => ({ request, userId: user?.id ?? null }),
        mutationFn: async ({ asset, values }) => {
            if (!request) {
                throw new ApiError(401, 'SESSION_CLOSED', 'Нет активной сессии')
            }

            const signal = AbortSignal.timeout(saveTimeoutMs)
            const response = asset
                ? await request('PUT', '/assets/{id}', {
                      path: { id: asset.id },
                      body: { name: values.name, decimals: values.decimals },
                      signal,
                  })
                : await request('POST', '/assets', {
                      body: {
                          symbol: values.symbol,
                          name: values.name,
                          decimals: values.decimals,
                      },
                      signal,
                  })

            return requireSavedAsset(response, { asset, values })
        },
        onSettled: async (_data, _error, _variables, context) => {
            const current = session.current
            const sameSession =
                Boolean(context?.request) &&
                current.request === context?.request &&
                current.userId === context?.userId
            if (!sameSession) {
                return
            }

            const assetsKey = marketKeys.assets()
            // Старая загрузка не должна перетереть свежие данные после инвалидации.
            await Promise.allSettled([cache.cancelQueries({ queryKey: assetsKey })])
            await Promise.allSettled([cache.invalidateQueries({ queryKey: assetsKey })])
        },
    })
}
