import { Activity, ChartNoAxesCombined, Wallet } from 'lucide-react'
import { NavLink, Outlet } from 'react-router'
import { cn } from '@/shared/utils'
import { Brand } from './Brand'
import { UserMenu } from './UserMenu'

const navigation = [
    { to: '/', label: 'Сервер', icon: Activity },
    { to: '/trade', label: 'Торги', icon: ChartNoAxesCombined },
    { to: '/wallet', label: 'Кошелёк', icon: Wallet },
]

export function MainLayout() {
    return (
        <>
            <header className="border-b bg-card">
                <div className="mx-auto flex max-w-[96rem] flex-wrap items-center gap-x-8 px-4 sm:px-6">
                    <Brand />
                    <nav
                        aria-label="Основная навигация"
                        className="order-last flex w-full justify-between sm:order-none sm:w-auto sm:gap-6"
                    >
                        {navigation.map(({ to, label, icon: Icon }) => (
                            <NavLink
                                key={to}
                                to={to}
                                end
                                className={cn(
                                    'flex h-11 items-center gap-1.5 sm:h-16',
                                    'border-b-2 border-transparent',
                                    'text-sm font-medium text-muted-foreground',
                                    'transition-colors hover:text-foreground',
                                    'aria-[current=page]:border-primary',
                                    'aria-[current=page]:text-primary',
                                )}
                            >
                                <Icon size={16} aria-hidden />
                                {label}
                            </NavLink>
                        ))}
                    </nav>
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
