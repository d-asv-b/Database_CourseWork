import { useEffect, useLayoutEffect, useRef, useState } from 'react'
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
import {
    clearAttempt,
    clearMarker,
    createAttempt,
    isConfirmedTransfer,
    markAttempt,
    readAttempt,
    readErrorMessage,
    sameAttempt,
    saveAttempt,
    saveErrorMessage,
    storageConflictMessage,
    storageDeleteMessage,
    type TransferAttempt,
} from '../recovery'
import type { TransferBody } from '../types'
import { transferKeys } from './queries'

export type TransferStatus = 'idle' | 'pending' | 'success' | 'error' | 'unknown'

interface TransferState {
    status: TransferStatus
    message: string
    restored: TransferAttempt | null
    storageError: string
}

type Request = NonNullable<ReturnType<typeof useAuth>['request']>

interface AttemptSnapshot {
    readonly key: string
    readonly body: Readonly<TransferBody>
    readonly owner: string
}

interface TransferSnapshot extends AttemptSnapshot {
    readonly request: Request | null
}

const transferTimeoutMs = 15_000

const successMessages: Record<TransferBody['direction'], string> = {
    DEPOSIT: 'Пополнение выполнено',
    WITHDRAW: 'Вывод выполнен',
}

const idleState: TransferState = { status: 'idle', message: '', restored: null, storageError: '' }

function toSettled(snapshot: AttemptSnapshot): AttemptSnapshot {
    return { key: snapshot.key, body: snapshot.body, owner: snapshot.owner }
}

function settleSnapshot(snapshot: AttemptSnapshot) {
    const cleared = clearAttempt(snapshot.owner, snapshot)
    if (cleared === 'cleared') {
        return { settled: null, storageError: '' }
    }

    if (cleared === 'mismatch') {
        return { settled: null, storageError: storageConflictMessage }
    }

    const marked = markAttempt(snapshot.owner, snapshot)
    if (marked === 'cleared') {
        return { settled: null, storageError: '' }
    }

    if (marked === 'mismatch') {
        return { settled: null, storageError: storageConflictMessage }
    }

    return { settled: toSettled(snapshot), storageError: storageDeleteMessage }
}

export function useTransfer() {
    const { request, user } = useAuth()
    const cache = useQueryClient()
    const [state, setState] = useState<TransferState>(idleState)
    const owner = user?.id ?? null
    const ownerRef = useRef<string | null>(null)
    const requestRef = useRef<Request | null>(null)
    const stateRef = useRef<TransferState>(idleState)
    const mounted = useRef(true)
    const locked = useRef(false)
    const attempt = useRef<TransferSnapshot | null>(null)
    const settled = useRef<AttemptSnapshot | null>(null)
    const generation = useRef(0)

    const mutation = useMutation({
        networkMode: 'always',
        retry: false,
        mutationFn: ({ key, body, request: send }: TransferSnapshot) => {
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

    // Снимок принадлежит только текущему пользователю и клиенту сессии.
    // Сохранённая попытка восстанавливается как неизвестная и никогда не отправляется сама.
    useLayoutEffect(() => {
        const ownerChanged = ownerRef.current !== owner
        const changed = ownerChanged || requestRef.current !== request
        ownerRef.current = owner
        requestRef.current = request

        if (ownerChanged) {
            settled.current = null
        }

        if (changed) {
            generation.current += 1
            locked.current = false
            attempt.current = null
        }

        let next: TransferState | null = changed ? { ...idleState } : null
        if (owner) {
            const preserved = stateRef.current
            const read = readAttempt(owner)
            if (read.error) {
                const message = readErrorMessage(read.error)
                attempt.current = null
                next = settled.current
                    ? { ...preserved, restored: null, storageError: message }
                    : { status: 'unknown', message, restored: null, storageError: message }
            } else if ('marker' in read) {
                attempt.current = null
                const cleared =
                    settled.current && settled.current.key === read.marker.key
                        ? clearAttempt(owner, settled.current)
                        : clearMarker(owner, read.marker)
                if (cleared === 'cleared') {
                    settled.current = null
                    next = { ...preserved, restored: null, storageError: '' }
                } else if (cleared === 'mismatch') {
                    next = { ...preserved, restored: null, storageError: storageConflictMessage }
                } else {
                    next = { ...preserved, restored: null, storageError: storageDeleteMessage }
                }
            } else if (read.attempt) {
                if (settled.current && sameAttempt(settled.current, read.attempt)) {
                    // Завершённый снимок не усыновляется как неизвестный: только повторяем очистку.
                    const outcome = settleSnapshot(settled.current)
                    settled.current = outcome.settled
                    next = { ...preserved, restored: null, storageError: outcome.storageError }
                } else {
                    // Другая запись вместо завершённой: не удаляем её, а восстанавливаем как неизвестную.
                    settled.current = null
                    attempt.current = {
                        key: read.attempt.key,
                        body: read.attempt.body,
                        owner,
                        request,
                    }
                    next = {
                        status: 'unknown',
                        message: unknownTransferMessage,
                        restored: read.attempt,
                        storageError: '',
                    }
                }
            } else if (settled.current) {
                settled.current = null
                next = { ...preserved, restored: null, storageError: '' }
            }
        }

        if (next) {
            stateRef.current = next
            setState(next)
        }
    }, [owner, request])

    function publish(next: TransferState) {
        stateRef.current = next
        setState(next)
    }

    function isCurrent(generationId: number) {
        return mounted.current && generation.current === generationId
    }

    function invalidate(unknownAsset: boolean) {
        // Первый GET истории мог ещё не получить данные: invalidateQueries его не отменит,
        // поэтому отменяем запрос явно до инвалидации и запускаем свежую загрузку.
        void cache.cancelQueries({ queryKey: transferKeys.all })
        void cache.invalidateQueries({ queryKey: accountsKeys.all })
        void cache.invalidateQueries({ queryKey: transferKeys.all })

        if (unknownAsset) {
            void cache.invalidateQueries({ queryKey: marketKeys.assets() })
        }
    }

    async function run(snapshot: TransferSnapshot, retrying = false) {
        const generationId = generation.current
        locked.current = true
        publish({ ...stateRef.current, status: 'pending', message: '' })

        try {
            const result = await mutation.mutateAsync(snapshot)
            if (!isCurrent(generationId)) {
                return
            }

            if (!isConfirmedTransfer(result, snapshot)) {
                // Неподтверждённый ответ 201 не доказывает успех: ключ и тело остаются для повтора.
                publish({ ...stateRef.current, status: 'unknown', message: unknownTransferMessage })
                return
            }

            attempt.current = null
            const outcome = settleSnapshot(snapshot)
            settled.current = outcome.settled
            publish({
                status: 'success',
                message: successMessages[snapshot.body.direction],
                restored: null,
                storageError: outcome.storageError,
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
                const outcome = settleSnapshot(snapshot)
                settled.current = outcome.settled
                publish({
                    status: 'error',
                    message: transferError(cause),
                    restored: null,
                    storageError: outcome.storageError,
                })
                const unknownAsset = cause instanceof ApiError && cause.code === 'ASSET_NOT_FOUND'
                invalidate(unknownAsset)
            } else if (retrying) {
                // Отказ повтора (401/403/429 и прочие ошибки запроса) не подтверждает исход операции.
                publish({ ...stateRef.current, status: 'unknown', message: unknownTransferMessage })
            } else {
                publish({ ...stateRef.current, status: 'unknown', message: transferError(cause) })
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

        if (!request || !owner) {
            publish({ ...stateRef.current, status: 'error', message: 'Нет активной сессии' })
            return
        }

        if (stateRef.current.storageError !== '') {
            return
        }

        let key: string
        try {
            key = crypto.randomUUID()
        } catch {
            publish({
                ...stateRef.current,
                status: 'error',
                message: 'Не удалось создать ключ операции',
            })
            return
        }

        let value: TransferAttempt
        try {
            value = createAttempt(body, key)
        } catch {
            publish({
                ...stateRef.current,
                status: 'error',
                message: 'Некорректные данные перевода',
            })
            return
        }

        // Запись сохраняется до первой отправки: без неё операция не уйдёт.
        const saved = saveAttempt(owner, value)
        if (saved.kind === 'failed') {
            const message = saveErrorMessage(saved.error)
            publish({ ...stateRef.current, status: 'error', message, storageError: message })
            return
        }

        if (saved.kind === 'existing') {
            // Чужую или уже начатую попытку не перезаписываем и не отправляем новую.
            attempt.current = {
                key: saved.attempt.key,
                body: saved.attempt.body,
                owner,
                request,
            }
            publish({
                status: 'unknown',
                message: unknownTransferMessage,
                restored: saved.attempt,
                storageError: '',
            })
            return
        }

        const snapshot: TransferSnapshot = {
            key: value.key,
            body: value.body,
            owner,
            request,
        }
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

        const read = readAttempt(snapshot.owner)
        if (read.error) {
            publish({ ...stateRef.current, storageError: readErrorMessage(read.error) })
            return
        }

        if (read.attempt) {
            if (!sameAttempt(snapshot, read.attempt)) {
                publish({ ...stateRef.current, storageError: storageConflictMessage })
                return
            }
        } else {
            // Своя запись исчезла: безопасно восстанавливаем её перед отправкой, не трогая чужую.
            const saved = saveAttempt(snapshot.owner, snapshot)
            if (saved.kind === 'failed') {
                publish({
                    ...stateRef.current,
                    status: 'unknown',
                    message: unknownTransferMessage,
                    storageError: saveErrorMessage(saved.error),
                })
                return
            }
            if (saved.kind === 'existing' && !sameAttempt(snapshot, saved.attempt)) {
                publish({ ...stateRef.current, storageError: storageConflictMessage })
                return
            }
        }

        await run(snapshot, true)
    }

    function clear() {
        if (locked.current) {
            return
        }

        const current = stateRef.current
        const final = current.status === 'success' || current.status === 'error'
        if (!final) {
            return
        }

        publish({ ...current, status: 'idle', message: '' })
    }

    function recheckStorage() {
        if (locked.current) {
            return
        }

        const currentOwner = ownerRef.current
        if (!currentOwner) {
            return
        }

        const current = stateRef.current
        const read = readAttempt(currentOwner)

        if (read.error) {
            const message = readErrorMessage(read.error)
            if (settled.current) {
                publish({ ...current, restored: null, storageError: message })
                return
            }

            if (attempt.current) {
                publish({ ...current, storageError: message })
                return
            }

            if (current.status === 'success' || current.status === 'error') {
                publish({ ...current, restored: null, storageError: message })
                return
            }

            publish({
                ...current,
                status: 'unknown',
                message,
                restored: null,
                storageError: message,
            })
            return
        }

        if ('marker' in read) {
            attempt.current = null
            const cleared =
                settled.current && settled.current.key === read.marker.key
                    ? clearAttempt(currentOwner, settled.current)
                    : clearMarker(currentOwner, read.marker)
            if (cleared === 'cleared') {
                settled.current = null
                publish({ ...current, restored: null, storageError: '' })
            } else if (cleared === 'mismatch') {
                publish({ ...current, restored: null, storageError: storageConflictMessage })
            } else {
                publish({ ...current, restored: null, storageError: storageDeleteMessage })
            }
            return
        }

        if (!read.attempt) {
            if (settled.current) {
                settled.current = null
                publish({ ...current, restored: null, storageError: '' })
                return
            }

            if (attempt.current) {
                publish({ ...current, storageError: '' })
                return
            }

            if (current.storageError !== '') {
                publish({ ...idleState })
            }
            return
        }

        if (settled.current) {
            if (sameAttempt(settled.current, read.attempt)) {
                const outcome = settleSnapshot(settled.current)
                settled.current = outcome.settled
                publish({ ...current, restored: null, storageError: outcome.storageError })
                return
            }

            // Вместо завершённой записи найдена другая: не удаляем её и восстанавливаем ниже.
            settled.current = null
        }

        if (attempt.current && !sameAttempt(attempt.current, read.attempt)) {
            publish({ ...current, storageError: storageConflictMessage })
            return
        }

        attempt.current = {
            key: read.attempt.key,
            body: read.attempt.body,
            owner: currentOwner,
            request: requestRef.current,
        }
        publish({
            status: 'unknown',
            message: unknownTransferMessage,
            restored: read.attempt,
            storageError: '',
        })
    }

    return {
        submit,
        retry,
        clear,
        recheckStorage,
        status: state.status,
        message: state.message,
        restored: state.restored,
        storageError: state.storageError,
    }
}
