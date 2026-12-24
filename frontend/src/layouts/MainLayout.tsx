import { ChartNoAxesCombined, Shield, Wallet } from 'lucide-react'
import { Link, NavLink, Outlet } from 'react-router'
import { canAccessAdmin } from '@/features/auth/permissions'
import { useAuth } from '@/features/auth/session/useAuth'
import { cn } from '@/shared/utils'
import { Brand } from './Brand'
import { UserMenu } from './UserMenu'

const navigation = [
    { to: '/trade', label: 'Торги', icon: ChartNoAxesCombined },
    { to: '/wallet', label: 'Кошелёк', icon: Wallet },
]

const admin = { to: '/admin', label: 'Управление', icon: Shield }

export function MainLayout() {
    const { user } = useAuth()
    const showAdmin = user && canAccessAdmin(user.permissions)
    const links = showAdmin ? [...navigation, admin] : navigation

    return (
        <>
            <header className="border-b bg-card">
                <div className="mx-auto flex max-w-[96rem] flex-wrap items-center gap-x-8 px-4 sm:px-6">
                    <Link to="/" aria-label="Биржа — главная" className="inline-flex rounded-md">
                        <Brand />
                    </Link>
                    {user && (
                        <nav
                            aria-label="Основная навигация"
                            className={cn(
                                'order-last flex w-full justify-between',
                                'md:order-none md:w-auto md:gap-6',
                            )}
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
                    )}
                    <div className="ml-auto flex h-14 items-center">
                        <UserMenu />
                    </div>
                </div>
            </header>
            <main className="mx-auto max-w-[96rem] px-4 py-8 sm:px-6">
                <Outlet />
            </main>
        </>
    )
}
