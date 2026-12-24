import { Moon } from 'lucide-react'
import { Switch } from 'radix-ui'
import { AuthField } from '@/features/auth/components/AuthField'
import { useAuth } from '@/features/auth/session/useAuth'
import { useTheme } from '@/shared/theme'
import { cn } from '@/shared/utils'

function ThemeSetting() {
    const { theme, setTheme } = useTheme()

    return (
        <label className="flex cursor-pointer items-center gap-3 rounded-xl border bg-card p-4 sm:p-6">
            <Moon size={18} aria-hidden />
            <span className="font-medium">Тёмная тема</span>
            <Switch.Root
                checked={theme === 'dark'}
                onCheckedChange={(checked) => setTheme(checked ? 'dark' : 'light')}
                className="group ml-auto h-6 w-11 shrink-0 rounded-full"
            >
                <svg viewBox="0 0 44 24" className="size-full" aria-hidden>
                    <rect
                        width="44"
                        height="24"
                        rx="12"
                        className="fill-input transition-colors group-data-[state=checked]:fill-primary"
                    />
                    <circle
                        cx="12"
                        cy="12"
                        r="9"
                        className={cn(
                            'fill-white dark:fill-background',
                            'group-data-[state=checked]:translate-x-[20px] motion-safe:transition-transform',
                        )}
                    />
                </svg>
            </Switch.Root>
        </label>
    )
}

export function SettingsPage() {
    const { user } = useAuth()

    return (
        <section className="mx-auto max-w-3xl space-y-6">
            <title>Настройки · Биржа</title>
            <h1>Настройки</h1>
            <ThemeSetting />
            <section className="rounded-xl border bg-card p-4 sm:p-6">
                <h2>Учётная запись</h2>
                <p className="mt-1 text-sm text-muted-foreground" id="account-note">
                    Смена имени и пароля пока недоступна.
                </p>
                <fieldset disabled aria-describedby="account-note" className="mt-5 grid gap-5">
                    <AuthField
                        label="Имя"
                        name="name"
                        autoComplete="name"
                        readOnly
                        value={user?.name ?? ''}
                    />
                    <div className="grid gap-4 border-t pt-5 sm:grid-cols-2">
                        <div className="sm:col-span-2">
                            <AuthField
                                label="Текущий пароль"
                                name="currentPassword"
                                type="password"
                                autoComplete="current-password"
                            />
                        </div>
                        <AuthField
                            label="Новый пароль"
                            name="newPassword"
                            type="password"
                            autoComplete="new-password"
                        />
                        <AuthField
                            label="Повторите новый пароль"
                            name="confirmation"
                            type="password"
                            autoComplete="new-password"
                        />
                    </div>
                </fieldset>
            </section>
        </section>
    )
}
