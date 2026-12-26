import type { QueryClient } from '@tanstack/react-query'
import { createApiClient } from '@/shared/api/client'
import { ApiError } from '@/shared/api/error'
import type { components, operations } from '@/shared/api/generated'

type Client = ReturnType<typeof createApiClient>
type Credentials = operations['login']['requestBody']['content']['application/json']
type Profile = components['schemas']['UserProfile']

type Guest = { user: null; request: null; getAccessToken?: undefined }
type State =
    | (Guest & { status: 'initializing' | 'anonymous' })
    | (Guest & { status: 'error'; operation: 'restore' | 'logout'; correlationId: string })
    | {
          status: 'authenticated'
          user: Profile
          request: Client['request']
          getAccessToken: Client['getAccessToken']
      }

const initializing: State = { status: 'initializing', user: null, request: null }
const anonymous: State = { status: 'anonymous', user: null, request: null }
const timeoutMs = 10_000

function isUserId(id: unknown): id is string {
    return (
        typeof id === 'string' && /^[1-9]\d{0,18}$/.test(id) && BigInt(id) <= 9223372036854775807n
    )
}

function isUserProfile(value: unknown): value is Profile {
    if (typeof value !== 'object' || value === null) {
        return false
    }

    const user = value as Partial<Profile>
    const identity =
        isUserId(user.id) && typeof user.name === 'string' && typeof user.email === 'string'
    const roles = Array.isArray(user.roles) && user.roles.every((role) => typeof role === 'string')
    const permissions =
        typeof user.permissions === 'number' &&
        Number.isInteger(user.permissions) &&
        user.permissions >= 0 &&
        user.permissions <= 0x7fffffff

    return identity && roles && permissions
}

function requireProfile(value: unknown): asserts value is Profile {
    if (!isUserProfile(value)) {
        throw new ApiError(200, 'INVALID_RESPONSE', 'Некорректный профиль пользователя.')
    }
}

export function createSession(cache: QueryClient) {
    let state: State = initializing
    let active: Client | undefined
    let signingIn: Promise<unknown> | undefined
    let started = false
    let channel: BroadcastChannel | undefined
    let revision = 0
    const listeners = new Set<() => void>()

    function subscribe(listener: () => void) {
        listeners.add(listener)

        return () => {
            listeners.delete(listener)
        }
    }

    function publish(next: State) {
        state = next
        listeners.forEach((listener) => listener())
    }

    function clear() {
        const previous = active
        active = undefined
        cache.clear()

        return previous?.close()
    }

    function listenForChanges() {
        if (typeof BroadcastChannel === 'undefined') {
            return
        }

        const tabs = new BroadcastChannel('exchange.session')
        channel = tabs
        tabs.onmessage = ({ data }) => {
            if (data !== 'login' && data !== 'logout') {
                return
            }

            // Не отзываем cookie другого пользователя и не переносим его профиль в эту вкладку.
            revision++
            signingIn = undefined
            void clear()
            publish(anonymous)
        }

        return () => {
            tabs.close()
            channel = undefined
        }
    }

    function fail(operation: 'restore' | 'logout', error: unknown) {
        const correlationId = error instanceof ApiError ? error.correlation_id : ''

        publish({ status: 'error', user: null, request: null, operation, correlationId })
    }

    async function connect(token?: string) {
        const client = createApiClient({
            accessToken: token,
            verifyProfile(profile) {
                requireProfile(profile)

                if (profile.id !== state.user?.id) {
                    throw new ApiError(401, 'SESSION_CHANGED', 'Пользователь изменился.')
                }

                publish({
                    status: 'authenticated',
                    user: profile,
                    request: client.request,
                    getAccessToken: client.getAccessToken,
                })
            },
            onExpired() {
                if (active === client) {
                    void clear()
                    publish(anonymous)
                }
            },
        })
        active = client

        try {
            if (!token) {
                await client.refresh()
            }

            if (active !== client) {
                return
            }

            // Токен только что выдан. Второй refresh при отказе профиля не нужен.
            const user = await client.request('GET', '/auth/me', {
                signal: AbortSignal.timeout(timeoutMs),
                refreshOnUnauthorized: false,
            })

            if (active !== client) {
                return
            }

            requireProfile(user)
            publish({
                status: 'authenticated',
                user,
                request: client.request,
                getAccessToken: client.getAccessToken,
            })
        } catch (error) {
            if (active !== client) {
                return
            }

            void clear()

            const unauthorized = error instanceof ApiError && error.status === 401
            if (unauthorized && token) {
                // При явном входе форма остаётся открытой и показывает причину отказа.
                throw new ApiError(
                    401,
                    'LOGIN_SESSION_REJECTED',
                    'Не удалось подтвердить сессию.',
                    error.correlation_id,
                )
            }

            if (unauthorized) {
                publish(anonymous)
                return
            }

            fail('restore', error)
        }
    }

    function start() {
        if (started) {
            return
        }

        started = true
        void connect()
    }

    async function login(credentials: Credentials) {
        if (state.status !== 'anonymous' || signingIn) {
            throw new Error('Вход сейчас недоступен.')
        }

        const pending = createApiClient().request('POST', '/auth/login', {
            body: credentials,
            signal: AbortSignal.timeout(timeoutMs),
        })
        signingIn = pending

        try {
            const tokens = await pending
            if (signingIn !== pending) {
                return
            }

            channel?.postMessage('login')
            await connect(tokens.access_token)
        } finally {
            if (signingIn === pending) {
                signingIn = undefined
            }
        }
    }

    async function logout() {
        const previous = active
        const logoutRevision = revision
        const pending = signingIn
        const retrying = state.status === 'error' && state.operation === 'logout'
        const canLogout = previous || pending || retrying
        if (!canLogout) {
            return
        }

        signingIn = undefined
        publish(initializing)
        await clear()

        // Сервер может установить cookie даже после отмены входа в интерфейсе.
        await pending?.catch(() => undefined)

        if (revision !== logoutRevision) {
            return
        }

        try {
            const client = previous ?? createApiClient()
            await client.request('POST', '/auth/logout', { signal: AbortSignal.timeout(timeoutMs) })
            if (revision === logoutRevision) {
                channel?.postMessage('logout')
                publish(anonymous)
            }
        } catch (error) {
            if (revision === logoutRevision) {
                fail('logout', error)
            }
        }
    }

    async function retry() {
        if (state.status !== 'error') {
            return
        }

        if (state.operation === 'logout') {
            return logout()
        }

        publish(initializing)
        await connect()
    }

    return { subscribe, listenForChanges, getSnapshot: () => state, start, login, logout, retry }
}

type Session = ReturnType<typeof createSession>
export type Auth = State & Pick<Session, 'login' | 'logout' | 'retry'>
