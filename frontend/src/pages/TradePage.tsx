import { lazy, Suspense } from 'react'
import { Link, useLocation } from 'react-router'
import { useAuth } from '@/features/auth/session/useAuth'
import { Button } from '@/shared/ui/button'
import { cn } from '@/shared/utils'

const Terminal = lazy(() => import('./Terminal'))

export function TradePage() {
    const { status } = useAuth()
    const { search } = useLocation()

    return (
        <div className="h-full">
            <title>Торговый терминал · Биржа</title>
            <h1 className="sr-only">Торговый терминал</h1>
            {status === 'initializing' && (
                <p
                    role="status"
                    className="grid h-full place-items-center text-center text-sm text-muted-foreground"
                >
                    Проверка сессии…
                </p>
            )}
            {status === 'anonymous' && (
                <div
                    className={cn(
                        'flex flex-wrap items-center justify-between gap-4',
                        'rounded-xl border bg-card p-4',
                    )}
                >
                    <p className="text-sm text-muted-foreground">
                        Для просмотра рынков и размещения заявок нужен вход в аккаунт.
                    </p>
                    <Button asChild>
                        <Link to="/login" state={{ tradeSearch: search }}>
                            Войти для торговли
                        </Link>
                    </Button>
                </div>
            )}
            {status === 'authenticated' && (
                <Suspense
                    fallback={
                        <p
                            role="status"
                            className="grid h-full place-items-center text-center text-sm text-muted-foreground"
                        >
                            Загрузка панелей…
                        </p>
                    }
                >
                    <Terminal />
                </Suspense>
            )}
        </div>
    )
}
