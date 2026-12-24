import { createContext, useContext } from 'react'
import type { Auth } from './session'

export const AuthContext = createContext<Auth | null>(null)

export function useAuth() {
    const auth = useContext(AuthContext)
    if (!auth) {
        throw new Error('useAuth requires AuthProvider')
    }

    return auth
}
