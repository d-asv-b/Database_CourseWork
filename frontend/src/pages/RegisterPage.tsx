import { zodResolver } from '@hookform/resolvers/zod'
import { useEffect, useRef } from 'react'
import { useForm } from 'react-hook-form'
import type { z } from 'zod'
import { useLocation, useNavigate } from 'react-router'
import { AuthField } from '@/features/auth/components/AuthField'
import { AuthForm } from '@/features/auth/components/AuthForm'
import { formError } from '@/features/auth/formError'
import { passwordHint, registrationSchema } from '@/features/auth/schemas'
import { createApiClient } from '@/shared/api/client'

function useRegistrationForm() {
    const { state } = useLocation()
    const navigate = useNavigate()
    const pending = useRef<AbortController | null>(null)
    const {
        register,
        handleSubmit,
        setError,
        formState: { errors, isSubmitting },
    } = useForm({
        resolver: zodResolver(registrationSchema),
    })

    useEffect(() => () => pending.current?.abort(), [])

    async function submit(body: z.output<typeof registrationSchema>) {
        if (pending.current) {
            return
        }

        const controller = new AbortController()
        pending.current = controller
        const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(10_000)])

        try {
            await createApiClient().request('POST', '/auth/register', { body, signal })
            if (!controller.signal.aborted) {
                await navigate('/login', {
                    replace: true,
                    state: { registeredEmail: body.email, tradeSearch: state?.tradeSearch },
                })
            }
        } catch (error) {
            if (!controller.signal.aborted) {
                setError('root', { message: formError(error) })
            }
        } finally {
            pending.current = null
        }
    }

    return { register, handleSubmit, submit, errors, isSubmitting }
}

export default function RegisterPage() {
    const { register, handleSubmit, submit, errors, isSubmitting } = useRegistrationForm()

    return (
        <AuthForm
            mode="register"
            onSubmit={handleSubmit(submit)}
            pending={isSubmitting}
            error={errors.root?.message}
        >
            <AuthField
                label="Имя"
                autoComplete="name"
                error={errors.name?.message}
                {...register('name')}
            />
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
                autoComplete="new-password"
                hint={passwordHint}
                error={errors.password?.message}
                {...register('password')}
            />
            <AuthField
                label="Повторите пароль"
                type="password"
                autoComplete="new-password"
                error={errors.confirmation?.message}
                {...register('confirmation')}
            />
        </AuthForm>
    )
}
