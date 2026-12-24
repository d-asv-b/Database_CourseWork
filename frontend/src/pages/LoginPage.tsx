import { zodResolver } from '@hookform/resolvers/zod'
import { useForm } from 'react-hook-form'
import { useLocation } from 'react-router'
import { AuthField } from '@/features/auth/components/AuthField'
import { AuthForm } from '@/features/auth/components/AuthForm'
import { formError } from '@/features/auth/formError'
import { loginSchema } from '@/features/auth/schemas'
import { useAuth } from '@/features/auth/session/useAuth'

export default function LoginPage() {
    const { login } = useAuth()
    const { state } = useLocation()
    const email: string = typeof state?.registeredEmail === 'string' ? state.registeredEmail : ''
    const {
        register,
        handleSubmit,
        setError,
        formState: { errors, isSubmitting },
    } = useForm({
        resolver: zodResolver(loginSchema),
        defaultValues: { email, password: '' },
    })

    const submit = handleSubmit(async (credentials) => {
        try {
            await login(credentials)
        } catch (error) {
            setError('root', { message: formError(error) })
        }
    })

    return (
        <AuthForm
            mode="login"
            onSubmit={submit}
            pending={isSubmitting}
            error={errors.root?.message}
        >
            {email && (
                <p role="status" className="text-sm text-success">
                    Аккаунт создан. Введите пароль для входа.
                </p>
            )}
            <AuthField
                label="Электронная почта"
                inputMode="email"
                autoComplete="username"
                autoCapitalize="none"
                spellCheck={false}
                error={errors.email?.message}
                {...register('email')}
            />
            <AuthField
                label="Пароль"
                type="password"
                autoComplete="current-password"
                error={errors.password?.message}
                {...register('password')}
            />
        </AuthForm>
    )
}
