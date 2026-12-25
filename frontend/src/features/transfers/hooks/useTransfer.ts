import { useEffect, useRef, useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { accountsKeys } from '@/features/accounts/hooks/queries'
import { useAuth } from '@/features/auth/session/useAuth'
import { marketKeys } from '@/features/market/hooks/queries'
import { ApiError } from '@/shared/api/error'
import {
    isConfirmedRetryRejection,
    isDefiniteRejection,
    transferError,
    unknownTransferMessage,
} from '../errors'
import type { TransferBody } from '../types'

export type TransferStatus = 'idle' | 'pending' | 'success' | 'error' | 'unknown'

interface TransferState {
    status: TransferStatus
    message: string
}

interface TransferAttempt {
    readonly key: string
    readonly body: Readonly<TransferBody>
    readonly owner: string | null
    readonly request: NonNullable<ReturnType<typeof useAuth>['request']>
}

const transferHistoryKey = ['transfers'] as const
const transferTimeoutMs = 15_000

const successMessages: Record<TransferBody['direction'], string> = {
    DEPOSIT: 'Пополнение выполнено',
    WITHDRAW: 'Вывод выполнен',
}

const idleState: TransferState = { status: 'idle', message: '' }

export function useTransfer() {
    const { request, user } = useAuth()
    const cache = useQueryClient()
    const [state, setState] = useState<TransferState>(idleState)
    const owner = user?.id ?? null
    const ownerRef = useRef(owner)
    const requestRef = useRef(request)
    const mounted = useRef(true)
    const locked = useRef(false)
    const attempt = useRef<TransferAttempt | null>(null)
    const generation = useRef(0)

    const mutation = useMutation({
        networkMode: 'always',
        retry: false,
        mutationFn: ({ key, body, request: send }: TransferAttempt) => {
            if (!send) {
                throw new ApiError(401, 'SESSION_CLOSED', 'Нет активной сессии')
            }

            return send('POST', '/transfers', {
                idempotencyKey: key,
                body: { ...body },
                signal: AbortSignal.timeout(transferTimeoutMs),
            })
        },
    })

    useEffect(() => {
        mounted.current = true

        return () => {
            mounted.current = false
        }
    }, [])

    // Снимок неизвестной операции принадлежит только текущему пользователю и клиенту сессии.
    useEffect(() => {
        if (ownerRef.current === owner && requestRef.current === request) {
            return
        }

        ownerRef.current = owner
        requestRef.current = request
        generation.current += 1
        locked.current = false
        attempt.current = null
        setState(idleState)
    }, [owner, request])

    function isCurrent(generationId: number) {
        return mounted.current && generation.current === generationId
    }

    function invalidate(unknownAsset: boolean) {
        void cache.invalidateQueries({ queryKey: accountsKeys.all })
        void cache.invalidateQueries({ queryKey: transferHistoryKey })

        if (unknownAsset) {
            void cache.invalidateQueries({ queryKey: marketKeys.assets() })
        }
    }

    async function run(snapshot: TransferAttempt, retrying = false) {
        const generationId = generation.current
        locked.current = true
        setState({ status: 'pending', message: '' })

        try {
            await mutation.mutateAsync(snapshot)
            if (!isCurrent(generationId)) {
                return
            }

            attempt.current = null
            setState({
                status: 'success',
                message: successMessages[snapshot.body.direction],
            })
            invalidate(false)
        } catch (cause) {
            if (!isCurrent(generationId)) {
                return
            }

            const confirmedRejection = retrying
                ? isConfirmedRetryRejection(cause)
                : isDefiniteRejection(cause)
            if (confirmedRejection) {
                attempt.current = null
                setState({ status: 'error', message: transferError(cause) })
                const unknownAsset = cause instanceof ApiError && cause.code === 'ASSET_NOT_FOUND'
                invalidate(unknownAsset)
            } else if (retrying) {
                // Отказ повтора (401/403/429 и прочие ошибки запроса) не подтверждает исход операции.
                setState({ status: 'unknown', message: unknownTransferMessage })
            } else {
                // Ключ и тело храним только в памяти до ручного повтора.
                setState({ status: 'unknown', message: transferError(cause) })
            }
        } finally {
            if (isCurrent(generationId)) {
                locked.current = false
            }
        }
    }

    async function submit(body: TransferBody) {
        if (locked.current || attempt.current) {
            return
        }

        if (!request) {
            setState({ status: 'error', message: 'Нет активной сессии' })
            return
        }

        let key: string
        try {
            key = crypto.randomUUID()
        } catch {
            setState({ status: 'error', message: 'Не удалось создать ключ операции' })
            return
        }

        const snapshot: TransferAttempt = Object.freeze({
            key,
            body: Object.freeze({ ...body }),
            owner,
            request,
        })
        attempt.current = snapshot
        await run(snapshot)
    }

    async function retry() {
        const snapshot = attempt.current
        const sameSession =
            snapshot?.owner === owner && snapshot.request === request && Boolean(request)
        if (locked.current || !snapshot || !sameSession) {
            return
        }

        await run(snapshot, true)
    }

    function clear() {
        if (locked.current) {
            return
        }

        setState((current) => {
            const final = current.status === 'success' || current.status === 'error'
            if (!final) {
                return current
            }

            return idleState
        })
    }

    return {
        submit,
        retry,
        clear,
        status: state.status,
        message: state.message,
    }
}
