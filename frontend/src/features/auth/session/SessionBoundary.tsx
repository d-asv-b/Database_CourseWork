import { Outlet } from 'react-router'
import { Button } from '@/shared/ui/button'
import { useAuth } from './useAuth'

interface SessionBoundaryProps {
    allowPending?: boolean
    allowRestoreError?: boolean
}

export function SessionBoundary({
    allowPending = false,
    allowRestoreError = false,
}: SessionBoundaryProps) {
    const auth = useAuth()

    if (auth.status === 'initializing' && !allowPending) {
        return (
            <main className="grid min-h-dvh place-items-center">
                <p role="status" className="text-sm text-muted-foreground">
                    Проверяем сессию…
                </p>
            </main>
        )
    }

    if (auth.status === 'error') {
        const bypass = allowRestoreError && auth.operation === 'restore'
        if (bypass) {
            return <Outlet />
        }

        const logout = auth.operation === 'logout'
        const title = logout ? 'Сервер не подтвердил выход' : 'Не удалось восстановить сессию'
        const message = logout
            ? 'Данные очищены на этом устройстве, но сессия на сервере может оставаться активной.'
            : 'Проверьте подключение к серверу и повторите попытку.'

        return (
            <main className="grid min-h-dvh place-items-center p-4">
                <section role="alert" className="max-w-md space-y-4 rounded-xl border bg-card p-6">
                    <h1>{title}</h1>
                    <p className="text-muted-foreground">{message}</p>
                    {auth.correlationId && (
                        <p className="text-sm break-all">
                            Код запроса: <code>{auth.correlationId}</code>
                        </p>
                    )}
                    <Button onClick={auth.retry}>{logout ? 'Повторить выход' : 'Повторить'}</Button>
                </section>
            </main>
        )
    }

    return <Outlet />
}
