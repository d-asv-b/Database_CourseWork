export const Permission = {
    ManageMarkets: 1,
    ManageAssets: 2,
    ReadAnyAccount: 4,
    ManageSimulation: 8,
} as const

export function hasPermission(permissions: number, required: number) {
    return (permissions & required) === required
}

export function canAccessAdmin(permissions: number) {
    return Object.values(Permission).some((right) => hasPermission(permissions, right))
}
