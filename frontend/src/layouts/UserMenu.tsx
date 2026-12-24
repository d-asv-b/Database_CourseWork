import { ChevronDown, CircleUserRound, LogIn, UserPlus } from 'lucide-react'
import { DropdownMenu } from 'radix-ui'
import { Link } from 'react-router'
import { cn } from '@/shared/utils'
import { Button } from '@/shared/ui/button'

const actions = [
    { to: '/login', label: 'Войти', icon: LogIn },
    { to: '/register', label: 'Регистрация', icon: UserPlus },
]

export function UserMenu() {
    return (
        <DropdownMenu.Root>
            <DropdownMenu.Trigger asChild>
                <Button variant="ghost" aria-label="Меню пользователя">
                    <CircleUserRound />
                    Гость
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
                    {actions.map(({ to, label, icon: Icon }) => (
                        <DropdownMenu.Item asChild key={to}>
                            <Link
                                to={to}
                                className={cn(
                                    'flex items-center gap-2 rounded-sm px-3 py-2.5 text-sm',
                                    'data-highlighted:bg-accent data-highlighted:outline-none',
                                )}
                            >
                                <Icon size={16} aria-hidden />
                                {label}
                            </Link>
                        </DropdownMenu.Item>
                    ))}
                </DropdownMenu.Content>
            </DropdownMenu.Portal>
        </DropdownMenu.Root>
    )
}
