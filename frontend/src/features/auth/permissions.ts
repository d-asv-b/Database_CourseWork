import type { components } from '@/shared/api/generated'

type Profile = components['schemas']['UserProfile']
type AdminUser = Pick<Profile, 'permissions' | 'roles'>
type AdminSectionPath = 'assets' | 'markets' | 'simulation' | 'analytics' | 'accounts'

type AdminSection = {
    readonly path: AdminSectionPath
    readonly label: string
    readonly canAccess: (user: AdminUser) => boolean
}

export const Permission = {
    ManageMarkets: 1,
    ManageAssets: 2,
    ReadAnyAccount: 4,
    ManageSimulation: 8,
} as const

export function hasPermission(permissions: number, required: number) {
    return (permissions & required) === required
}

export const adminSections: readonly AdminSection[] = [
    {
        path: 'assets',
        label: 'Активы',
        canAccess: (user) => hasPermission(user.permissions, Permission.ManageAssets),
    },
    {
        path: 'markets',
        label: 'Рынки',
        canAccess: (user) => hasPermission(user.permissions, Permission.ManageMarkets),
    },
    {
        path: 'simulation',
        label: 'Симуляция',
        canAccess: (user) => hasPermission(user.permissions, Permission.ManageSimulation),
    },
    {
        path: 'analytics',
        label: 'Аналитика',
        canAccess: (user) => user.roles.includes('ADMIN'),
    },
    {
        path: 'accounts',
        label: 'Счета пользователей',
        canAccess: (user) => hasPermission(user.permissions, Permission.ReadAnyAccount),
    },
]

export function availableAdminSections(user: AdminUser) {
    return adminSections.filter((section) => section.canAccess(user))
}

export function canAccessAdmin(user: AdminUser) {
    return availableAdminSections(user).length > 0
}
