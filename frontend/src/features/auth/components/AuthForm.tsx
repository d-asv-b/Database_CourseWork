import type { ComponentProps } from 'react'
import { Link, useLocation } from 'react-router'
import { Button } from '@/shared/ui/button'

interface FormProps extends ComponentProps<'form'> {
    mode: 'login' | 'register'
    pending: boolean
    error?: string
}

export function AuthForm({ mode, pending, error, children, ...props }: FormProps) {
    const { state } = useLocation()
    const register = mode === 'register'
    const title = register ? 'Регистрация' : 'Вход'
    const submit = register ? 'Создать аккаунт' : 'Войти'
    const progress = register ? 'Создаём аккаунт…' : 'Входим…'
    const switchLabel = register ? 'Войти' : 'Зарегистрироваться'

    return (
        <>
            <title>{`${title} · Биржа`}</title>
            <h1 className="mb-6">{title}</h1>
            <form {...props} method="post" noValidate aria-busy={pending}>
                <fieldset disabled={pending} className="space-y-4">
                    {children}
                    {error && (
                        <p className="text-sm break-words text-destructive" role="alert">
                            {error}
                        </p>
                    )}
                    <Button type="submit" disabled={pending} className="w-full">
                        {pending ? progress : submit}
                    </Button>
                </fieldset>
            </form>
            <p className="mt-6 text-center text-sm text-muted-foreground">
                {register ? 'Уже есть аккаунт?' : 'Нет аккаунта?'}{' '}
                {pending ? (
                    <span aria-disabled="true">{switchLabel}</span>
                ) : (
                    <Link
                        className="text-primary hover:underline"
                        state={{ tradeSearch: state?.tradeSearch }}
                        to={register ? '/login' : '/register'}
                    >
                        {switchLabel}
                    </Link>
                )}
            </p>
        </>
    )
}
