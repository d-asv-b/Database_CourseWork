import { ChartNoAxesCombined, Shield } from 'lucide-react'
import { Link, NavLink, Outlet } from 'react-router'
import { canAccessAdmin } from '@/features/auth/permissions'
import { useAuth } from '@/features/auth/session/useAuth'
import { cn } from '@/shared/utils'
import { Brand } from './Brand'
import { ThemeToggle } from './ThemeToggle'
import { UserMenu } from './UserMenu'

const navigation = [{ to: '/trade', label: 'Торги', icon: ChartNoAxesCombined }]

const admin = { to: '/admin', label: 'Управление', icon: Shield }

export function MainLayout({ terminal = false }: { terminal?: boolean } = {}) {
    const { user, status } = useAuth()
    const showAdmin = user && canAccessAdmin(user.permissions)
    const links = showAdmin ? [...navigation, admin] : navigation

    return (
        <div className={terminal ? 'flex h-dvh flex-col' : undefined}>
            <header className="border-b bg-card">
                <div className="flex flex-wrap items-center gap-x-2 px-3 md:gap-x-8 md:px-4">
                    <Link
                        to="/trade"
                        aria-label="Биржа — главная"
                        className="inline-flex rounded-md"
                    >
                        <Brand />
                    </Link>
                    <nav
                        aria-label="Основная навигация"
                        className={cn('order-last flex w-full gap-6', 'md:order-none md:w-auto')}
                    >
                        {links.map(({ to, label, icon: Icon }) => (
                            <NavLink
                                key={to}
                                to={to}
                                end
                                className={cn(
                                    'flex h-11 items-center gap-1.5 md:h-16',
                                    'border-b-2 border-transparent',
                                    'text-sm font-medium text-muted-foreground',
                                    'transition-colors hover:text-foreground',
                                    'aria-[current=page]:border-primary',
                                    'aria-[current=page]:text-primary',
                                )}
                            >
                                <Icon size={16} className="hidden sm:block" aria-hidden />
                                {label}
                            </NavLink>
                        ))}
                    </nav>
                    <div className="ml-auto flex h-14 items-center gap-1">
                        <ThemeToggle />
                        {status === 'initializing' ? (
                            <span
                                role="status"
                                className="h-9 w-16 animate-pulse rounded-md bg-muted"
                            >
                                <span className="sr-only">Проверяем сессию…</span>
                            </span>
                        ) : (
                            <UserMenu />
                        )}
                    </div>
                </div>
            </header>
            <main
                className={
                    terminal ? 'flex-1 p-2 xl:min-h-0' : 'mx-auto max-w-[96rem] px-4 py-8 sm:px-6'
                }
            >
                <Outlet />
            </main>
        </div>
    )
}
