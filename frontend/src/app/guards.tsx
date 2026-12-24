import { Navigate, Outlet } from 'react-router'
import { useAuth } from '@/features/auth/session/useAuth'

export function RequireAuth() {
    const { user } = useAuth()

    return user ? <Outlet /> : <Navigate to="/login" replace />
}

export function RequireGuest() {
    const { user } = useAuth()

    return user ? <Navigate to="/trade" replace /> : <Outlet />
}

export function RequirePermission({ check }: { check: (permissions: number) => boolean }) {
    const { user } = useAuth()
    const allowed = user && check(user.permissions)

    return allowed ? <Outlet /> : <Navigate to="/403" replace />
}
