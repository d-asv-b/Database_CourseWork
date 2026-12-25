import { skipToken, useQuery } from '@tanstack/react-query'
import { useAuth } from '@/features/auth/session/useAuth'

export const accountsKeys = {
    all: ['accounts'] as const,
}

export function useAccounts() {
    const { request } = useAuth()

    return useQuery({
        queryKey: accountsKeys.all,
        refetchInterval: 5000,
        queryFn: request ? ({ signal }) => request('GET', '/accounts', { signal }) : skipToken,
    })
}
