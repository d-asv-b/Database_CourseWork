import { Navigate, Outlet, useLocation } from 'react-router'
import { useAuth } from '@/features/auth/session/useAuth'
import type { components } from '@/shared/api/generated'

type Profile = components['schemas']['UserProfile']

export function RequireAuth() {
    const { user } = useAuth()

    return user ? <Outlet /> : <Navigate to="/login" replace />
}

export function RequireGuest() {
    const { user } = useAuth()

    const { state } = useLocation()
    const search = typeof state?.tradeSearch === 'string' ? state.tradeSearch : ''

    return user ? <Navigate to={{ pathname: '/trade', search }} replace /> : <Outlet />
}

export function RequirePermission({ check }: { check: (user: Profile) => boolean }) {
    const { user } = useAuth()
    const allowed = user !== null && check(user)

    return allowed ? <Outlet /> : <Navigate to="/403" replace />
}
