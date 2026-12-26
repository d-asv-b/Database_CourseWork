import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { skipToken, useQuery, useQueryClient } from '@tanstack/react-query'
import { useAuth } from '@/features/auth/session/useAuth'
import { ApiError } from '@/shared/api/error'
import {
    canRun,
    expectedState,
    parseSimulationState,
    type SimulationCommand,
    type SimulationState,
} from '../types'

type Request = NonNullable<ReturnType<typeof useAuth>['request']>

export interface SimulationResult {
    command: SimulationCommand
    error: unknown | null
}

const stateKey = ['simulation', 'state'] as const
const pollIntervalMs = 2500
const stateTimeoutMs = 10_000
const commandTimeoutMs = 15_000

const commandEndpoints: Record<
    SimulationCommand,
    '/simulation/start' | '/simulation/pause' | '/simulation/resume' | '/simulation/stop'
> = {
    start: '/simulation/start',
    pause: '/simulation/pause',
    resume: '/simulation/resume',
    stop: '/simulation/stop',
}

function isForbidden(error: unknown) {
    return error instanceof ApiError && error.status === 403
}

function stateSignal(signal: AbortSignal) {
    return AbortSignal.any([signal, AbortSignal.timeout(stateTimeoutMs)])
}

export function useSimulation() {
    const { request, user } = useAuth()
    const cache = useQueryClient()
    const userId = user?.id ?? null
    const [pending, setPending] = useState<SimulationCommand | null>(null)
    const [result, setResult] = useState<SimulationResult | null>(null)
    const [reconciling, setReconciling] = useState(false)
    const [forbidden, setForbidden] = useState(false)
    const mounted = useRef(true)
    const locked = useRef(false)
    const pendingRef = useRef<SimulationCommand | null>(null)
    const reconcilingRef = useRef(false)
    const forbiddenRef = useRef(false)
    const generation = useRef(0)
    const fetchEpoch = useRef(0)
    const session = useRef<{ request: Request | null; userId: string | null }>({
        request,
        userId,
    })
    const latest = useRef<{ state: SimulationState | undefined; error: unknown | null }>({
        state: undefined,
        error: null,
    })

    const query = useQuery<SimulationState>({
        queryKey: stateKey,
        enabled: request !== null,
        retry: false,
        refetchInterval: (current) => {
            if (!request || forbiddenRef.current || pendingRef.current !== null) {
                return false
            }

            if (isForbidden(current.state.error)) {
                return false
            }

            return pollIntervalMs
        },
        queryFn: request
            ? async ({ signal }) => {
                  const startedGeneration = generation.current
                  const startedEpoch = fetchEpoch.current
                  const sender = request
                  const owner = userId

                  let response: unknown
                  try {
                      response = await sender('GET', '/simulation/state', {
                          signal: stateSignal(signal),
                      })
                  } catch (error) {
                      if (isForbidden(error)) {
                          forbiddenRef.current = true
                          if (mounted.current) {
                              setForbidden(true)
                          }
                      }
                      throw error
                  }

                  const sameSession =
                      generation.current === startedGeneration &&
                      session.current.request === sender &&
                      session.current.userId === owner
                  const currentEpoch = fetchEpoch.current === startedEpoch
                  if (!sameSession || !currentEpoch) {
                      throw new DOMException('Stale simulation state response.', 'AbortError')
                  }

                  const next = parseSimulationState(response)

                  forbiddenRef.current = false
                  if (mounted.current) {
                      setForbidden(false)
                  }
                  if (reconcilingRef.current) {
                      reconcilingRef.current = false
                      if (mounted.current) {
                          setReconciling(false)
                      }
                  }

                  return next
              }
            : skipToken,
    })

    useEffect(() => {
        mounted.current = true

        return () => {
            mounted.current = false
        }
    }, [])

    useLayoutEffect(() => {
        latest.current = { state: query.data, error: query.error ?? null }
    }, [query.data, query.error])

    // Снимок команды и кеш принадлежат только текущему клиенту сессии.
    useLayoutEffect(() => {
        const previous = session.current
        const changed = previous.request !== request || previous.userId !== userId
        if (!changed) {
            return
        }

        session.current = { request, userId }
        generation.current += 1
        fetchEpoch.current += 1
        locked.current = false
        pendingRef.current = null
        reconcilingRef.current = false
        forbiddenRef.current = false
        latest.current = { state: undefined, error: null }

        setPending(null)
        setResult(null)
        setReconciling(false)
        setForbidden(false)
        void cache.cancelQueries({ queryKey: stateKey })
        cache.removeQueries({ queryKey: stateKey })
    }, [request, userId, cache])

    function isCurrent(sender: Request | null, owner: string | null, startedGeneration: number) {
        return (
            mounted.current &&
            generation.current === startedGeneration &&
            session.current.request === sender &&
            session.current.userId === owner
        )
    }

    async function run(command: SimulationCommand): Promise<void> {
        if (locked.current || pendingRef.current !== null) {
            return
        }

        const sender = session.current.request
        const current = latest.current
        const ready =
            sender !== null &&
            current.state !== undefined &&
            current.error === null &&
            !reconcilingRef.current &&
            !forbiddenRef.current
        if (!ready || !current.state || !canRun(current.state, command)) {
            return
        }

        locked.current = true
        pendingRef.current = command
        setPending(command)
        setResult(null)

        const startedGeneration = generation.current
        const owner = session.current.userId
        // Ответ GET, начатого до команды, уже не описывает состояние после неё.
        fetchEpoch.current += 1
        void cache.cancelQueries({ queryKey: stateKey })

        let clarify = false
        try {
            const response = await sender('POST', commandEndpoints[command], {
                signal: AbortSignal.timeout(commandTimeoutMs),
            })
            if (!isCurrent(sender, owner, startedGeneration)) {
                return
            }

            const next = parseSimulationState(response)
            if (next !== expectedState(command)) {
                throw new ApiError(
                    200,
                    'INVALID_RESPONSE',
                    'Сервер вернул неожиданное состояние симуляции.',
                )
            }

            cache.setQueryData(stateKey, next)
            latest.current = { state: next, error: null }
            setResult({ command, error: null })
        } catch (error) {
            if (!isCurrent(sender, owner, startedGeneration)) {
                return
            }

            if (isForbidden(error)) {
                forbiddenRef.current = true
                setForbidden(true)
            }

            reconcilingRef.current = true
            setReconciling(true)
            setResult({ command, error })
            clarify = true
        } finally {
            if (isCurrent(sender, owner, startedGeneration)) {
                locked.current = false
                pendingRef.current = null
                setPending(null)
                if (clarify) {
                    void cache.invalidateQueries({ queryKey: stateKey })
                }
            }
        }
    }

    function refresh() {
        if (!session.current.request || pendingRef.current !== null) {
            return
        }

        fetchEpoch.current += 1
        void cache.cancelQueries({ queryKey: stateKey })
        void query.refetch()
    }

    const queryError = query.error ?? null
    const canCommand = Boolean(
        request &&
        query.data !== undefined &&
        queryError === null &&
        pending === null &&
        !reconciling &&
        !forbidden,
    )

    return {
        state: request ? query.data : undefined,
        updatedAt: request ? query.dataUpdatedAt : 0,
        isFetching: request ? query.isFetching : false,
        queryError: request ? queryError : null,
        pending,
        reconciling,
        canCommand,
        run,
        refresh,
        result,
    }
}
