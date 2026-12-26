import { apiBaseUrl } from '@/shared/config/env'
import type { Endpoint, Method, Operation, RequestArgs, RequestOptions, Result } from './contract'
import { ApiError, readResponse, transportError } from './error'
import type { components } from './generated'

const refreshTimeoutMs = 10_000
type PublicEndpoint = Exclude<Endpoint, '/auth/refresh'>

interface ClientOptions {
    accessToken?: string
    verifyProfile?: (profile: unknown) => void
    onExpired?: () => void
}

const cookieEndpoints = new Set<Endpoint>(['/auth/login', '/auth/refresh', '/auth/logout'])

function requestUrl(endpoint: Endpoint, { path, query }: RequestOptions) {
    const route = endpoint.replace(/\{(\w+)\}/g, (_, name: string) => {
        const value = path?.[name]
        if (!value || value === '.' || value === '..') {
            throw new TypeError(`Invalid path parameter: ${name}`)
        }
        return encodeURIComponent(value)
    })

    const params = new URLSearchParams()
    for (const [key, value] of Object.entries(query ?? {})) {
        if (value !== undefined) {
            params.set(key, String(value))
        }
    }
    return apiBaseUrl + route + (params.size ? `?${params}` : '')
}

function checkAbort(signal?: AbortSignal) {
    if (!signal?.aborted) {
        return
    }
    if (signal.reason instanceof Error && signal.reason.name === 'TimeoutError') {
        throw transportError(signal.reason)
    }
    signal.throwIfAborted()
}

// Отмена одного запроса не должна отменять общую ротацию cookie.
function waitForRefresh(pending: Promise<void>, signal?: AbortSignal) {
    if (!signal) {
        return pending
    }
    return new Promise<void>((resolve, reject) => {
        const abort = () => reject(signal.reason)
        signal.addEventListener('abort', abort, { once: true })
        pending.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort))
    }).catch((error) => {
        checkAbort(signal)
        throw error
    })
}

function isAuthTokens(value: unknown): value is components['schemas']['AuthTokens'] {
    if (typeof value !== 'object' || value === null) {
        return false
    }

    const validToken =
        'access_token' in value &&
        typeof value.access_token === 'string' &&
        value.access_token.trim().length > 0
    const validType = 'token_type' in value && value.token_type === 'Bearer'
    const validLifetime =
        'expires_in' in value &&
        typeof value.expires_in === 'number' &&
        Number.isSafeInteger(value.expires_in) &&
        value.expires_in > 0

    return validToken && validType && validLifetime
}

function isUnauthorized(error: unknown) {
    return error instanceof ApiError && error.status === 401
}

function isOrder(value: unknown): value is components['schemas']['Order'] {
    if (typeof value !== 'object' || value === null) {
        return false
    }

    const order = value as Record<string, unknown>
    const stringField = (key: string) => Object.hasOwn(order, key) && typeof order[key] === 'string'
    const nullableString = (key: string) =>
        Object.hasOwn(order, key) && (typeof order[key] === 'string' || order[key] === null)
    const validStatus =
        typeof order.status === 'string' &&
        ['OPEN', 'PARTIALLY_FILLED', 'FILLED', 'CANCELED', 'REJECTED'].includes(order.status)

    return (
        stringField('id') &&
        (order.id as string).length > 0 &&
        stringField('market_id') &&
        (order.side === 'BUY' || order.side === 'SELL') &&
        (order.order_type === 'LIMIT' || order.order_type === 'MARKET') &&
        validStatus &&
        stringField('quantity') &&
        stringField('filled_quantity') &&
        stringField('remaining_quantity') &&
        nullableString('price') &&
        stringField('created_at') &&
        nullableString('updated_at') &&
        typeof order.matching_pending === 'boolean'
    )
}

function prepareRequest(method: string, endpoint: Endpoint, options: RequestOptions) {
    const cookies = cookieEndpoints.has(endpoint)
    const url = requestUrl(endpoint, options)
    const body = JSON.stringify(options.body)
    const { signal, idempotencyKey } = options

    return async function send(token?: string) {
        checkAbort(signal)

        const headers = new Headers({ Accept: 'application/json' })
        if (body !== undefined) {
            headers.set('Content-Type', 'application/json')
        }
        if (token) {
            headers.set('Authorization', `Bearer ${token}`)
        }
        if (cookies) {
            headers.set('X-CSRF-Protection', '1')
        }
        if (idempotencyKey) {
            headers.set('Idempotency-Key', idempotencyKey)
        }

        try {
            const response = await fetch(url, {
                method,
                body,
                headers,
                credentials: cookies ? 'include' : 'omit',
                redirect: 'error',
                signal,
            })
            const data = await readResponse(response)

            const invalidLogin = endpoint === '/auth/login' && !isAuthTokens(data)
            if (invalidLogin) {
                throw new ApiError(
                    response.status,
                    'INVALID_RESPONSE',
                    'Сервер не вернул токен доступа.',
                    response.headers.get('X-Correlation-Id') ?? '',
                )
            }

            if (method === 'POST' && endpoint === '/orders' && !isOrder(data)) {
                throw new ApiError(
                    response.status,
                    'INVALID_RESPONSE',
                    'Сервер вернул некорректный ответ по заявке.',
                    response.headers.get('X-Correlation-Id') ?? '',
                )
            }

            return data
        } catch (error) {
            checkAbort(signal)
            throw transportError(error)
        }
    }
}

// Один экземпляр на сессию: запросы прошлого пользователя нельзя повторять от имени нового.
export function createApiClient({ accessToken, onExpired, verifyProfile }: ClientOptions = {}) {
    // Запросы одного поколения разделяют результат ротации, даже если 401 пришёл после тайм-аута.
    let generation: { rotation?: Promise<void> } = {}
    let closed = false

    function ensureOpen() {
        if (closed) {
            throw new ApiError(401, 'SESSION_CLOSED', 'Сессия завершена.')
        }
    }

    function expire() {
        if (closed) {
            return
        }
        closed = true
        accessToken = undefined
        onExpired?.()
    }

    async function rotate() {
        try {
            const signal = AbortSignal.timeout(refreshTimeoutMs)
            const send = prepareRequest('POST', '/auth/refresh', { signal })
            const tokens = await send()

            if (!isAuthTokens(tokens)) {
                throw new ApiError(200, 'INVALID_RESPONSE', 'Сервер не вернул токен доступа.')
            }

            // Cookie общая для вкладок. Проверяем владельца до публикации нового токена.
            if (!closed && accessToken && verifyProfile) {
                const readProfile = prepareRequest('GET', '/auth/me', { signal })
                const profile = await readProfile(tokens.access_token)
                ensureOpen()
                verifyProfile(profile)
            }

            if (!closed) {
                accessToken = tokens.access_token
            }
        } catch (error) {
            if (isUnauthorized(error)) {
                expire()
            }
            throw error
        }
    }

    async function refresh() {
        ensureOpen()

        generation.rotation ??= rotate().finally(() => {
            generation = {}
        })

        return generation.rotation
    }

    // Перед logout дожидаемся ротации HttpOnly cookie, даже если обновление завершилось ошибкой.
    async function close() {
        closed = true
        accessToken = undefined

        await generation.rotation?.catch(() => undefined)
    }

    function request<P extends PublicEndpoint, M extends Method<P>>(
        method: M,
        endpoint: P,
        ...args: RequestArgs<Operation<P, M>>
    ): Promise<Result<Operation<P, M>>>
    async function request(
        method: string,
        endpoint: Endpoint,
        options: RequestOptions = {},
    ): Promise<unknown> {
        if (endpoint === '/auth/refresh') {
            throw new TypeError('Для обновления сессии используйте api.refresh().')
        }

        const cookies = cookieEndpoints.has(endpoint)
        const protectedRoute =
            !cookies && endpoint !== '/auth/register' && endpoint !== '/demo/echo'
        const send = prepareRequest(method, endpoint, options)
        if (!protectedRoute) {
            return send()
        }

        ensureOpen()

        const { signal } = options
        const original = accessToken
        const startedIn = generation
        const replayable = !(method === 'POST' && endpoint === '/orders')
        let result: unknown

        try {
            result = await send(original)
        } catch (error) {
            // Только явный отказ авторизации допускает повтор записи. Ответ мог прийти после чужого refresh.
            const allowRefresh = options.refreshOnUnauthorized !== false
            const canRetry = allowRefresh && isUnauthorized(error) && original && !closed
            if (!canRetry) {
                throw error
            }

            checkAbort(signal)

            if (original === accessToken) {
                const rotation = startedIn.rotation ?? refresh()
                try {
                    await waitForRefresh(rotation, signal)
                } catch (refreshError) {
                    checkAbort(signal)
                    // Явный 401 на POST /orders остаётся отказом авторизации, а не неизвестным исходом.
                    if (!replayable) {
                        throw error
                    }
                    throw refreshError
                }
            }

            checkAbort(signal)

            // Отказ авторизации подтверждён сервером: повторять запись нельзя, даже если refresh удался.
            if (!replayable || closed || !accessToken) {
                throw error
            }

            const current = accessToken
            try {
                result = await send(current)
            } catch (retryError) {
                const sessionExpired = isUnauthorized(retryError) && current === accessToken
                if (sessionExpired) {
                    expire()
                }

                throw retryError
            }
        }

        ensureOpen()

        return result
    }

    return { request, refresh, close, getAccessToken: () => accessToken }
}
