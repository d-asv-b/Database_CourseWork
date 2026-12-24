import { Suspense } from 'react'
import { Outlet } from 'react-router'
import { cn } from '@/shared/utils'
import { Brand } from './Brand'
import { ThemeToggle } from './ThemeToggle'

export function AuthLayout() {
    return (
        <main className="flex min-h-dvh flex-col items-center justify-center gap-6 px-4 py-8">
            <div className="absolute top-3 right-3">
                <ThemeToggle />
            </div>
            <Brand />
            <div
                className={cn(
                    'w-full max-w-md p-5 sm:p-8',
                    'rounded-xl border bg-card text-card-foreground shadow-lg',
                )}
            >
                <Suspense fallback={<p role="status">Загрузка формы…</p>}>
                    <Outlet />
                </Suspense>
            </div>
        </main>
    )
}
