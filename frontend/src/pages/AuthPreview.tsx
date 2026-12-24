import { Link } from 'react-router'
import { Button } from '@/shared/ui/button'
import { Input } from '@/shared/ui/input'

export function AuthPreview({ mode }: { mode: 'login' | 'register' }) {
    const register = mode === 'register'
    const title = register ? 'Регистрация' : 'Вход'

    return (
        <>
            <title>{`${title} · Биржа`}</title>
            <h1>{title}</h1>
            <p className="mt-2 mb-6 text-sm text-muted-foreground">
                Предпросмотр формы. Авторизация пока недоступна.
            </p>
            <fieldset disabled className="space-y-4">
                {register && (
                    <label className="grid gap-1.5 text-sm font-medium">
                        Имя
                        <Input autoComplete="off" />
                    </label>
                )}
                <label className="grid gap-1.5 text-sm font-medium">
                    Электронная почта
                    <Input type="email" placeholder="name@example.com" autoComplete="off" />
                </label>
                <label className="grid gap-1.5 text-sm font-medium">
                    Пароль
                    <Input type="password" autoComplete="off" />
                </label>
                {register && (
                    <label className="grid gap-1.5 text-sm font-medium">
                        Повторите пароль
                        <Input type="password" autoComplete="off" />
                    </label>
                )}
                <Button type="button" className="w-full">
                    {register ? 'Создать аккаунт' : 'Войти'}
                </Button>
            </fieldset>
            <p className="mt-6 text-center text-sm text-muted-foreground">
                {register ? 'Уже есть аккаунт?' : 'Нет аккаунта?'}{' '}
                <Link
                    className="text-primary hover:underline"
                    to={register ? '/login' : '/register'}
                >
                    {register ? 'Войти' : 'Зарегистрироваться'}
                </Link>
            </p>
        </>
    )
}
