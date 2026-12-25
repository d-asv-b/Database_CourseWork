import {
    ChevronDown,
    CircleUserRound,
    LogIn,
    LogOut,
    Settings,
    UserPlus,
    Wallet,
} from 'lucide-react'
import { DropdownMenu } from 'radix-ui'
import { Link, useLocation } from 'react-router'
import { useAuth } from '@/features/auth/session/useAuth'
import { cn } from '@/shared/utils'
import { Button } from '@/shared/ui/button'

const accountActions = [
    { to: '/wallet', label: 'Кошелёк', icon: Wallet },
    { to: '/settings', label: 'Настройки', icon: Settings },
]

const guestActions = [
    { to: '/login', label: 'Войти', icon: LogIn },
    { to: '/register', label: 'Регистрация', icon: UserPlus },
]

const itemClass = cn(
    'flex cursor-pointer items-center gap-2 rounded-sm px-3 py-2.5 text-sm',
    'data-highlighted:bg-accent data-highlighted:outline-none',
)

export function UserMenu() {
    const { user, logout } = useAuth()
    const { pathname, search } = useLocation()
    const authState = !user && pathname === '/trade' ? { tradeSearch: search } : undefined
    const actions = user ? accountActions : guestActions

    return (
        <DropdownMenu.Root>
            <DropdownMenu.Trigger asChild>
                <Button variant="ghost" aria-label="Меню пользователя">
                    <CircleUserRound />
                    <span className="hidden max-w-20 truncate min-[380px]:inline sm:max-w-48">
                        {user?.name ?? 'Гость'}
                    </span>
                    <ChevronDown />
                </Button>
            </DropdownMenu.Trigger>
            <DropdownMenu.Portal>
                <DropdownMenu.Content
                    align="end"
                    sideOffset={6}
                    className={cn(
                        'z-50 min-w-48 p-1',
                        'rounded-md border shadow-lg',
                        'bg-popover text-popover-foreground',
                    )}
                >
                    {user && (
                        <>
                            <DropdownMenu.Label className="max-w-60 px-3 py-2 text-sm break-words">
                                {user.name}
                                <span className="block text-xs text-muted-foreground">
                                    {user.roles.join(', ')}
                                </span>
                            </DropdownMenu.Label>
                            <DropdownMenu.Separator className="my-1 h-px bg-border" />
                        </>
                    )}
                    {actions.map(({ to, label, icon: Icon }) => (
                        <DropdownMenu.Item asChild key={to}>
                            <Link to={to} state={authState} className={itemClass}>
                                <Icon size={16} aria-hidden />
                                {label}
                            </Link>
                        </DropdownMenu.Item>
                    ))}
                    {user && (
                        <>
                            <DropdownMenu.Separator className="my-1 h-px bg-border" />
                            <DropdownMenu.Item className={itemClass} onSelect={() => void logout()}>
                                <LogOut size={16} aria-hidden />
                                Выйти
                            </DropdownMenu.Item>
                        </>
                    )}
                </DropdownMenu.Content>
            </DropdownMenu.Portal>
        </DropdownMenu.Root>
    )
}
