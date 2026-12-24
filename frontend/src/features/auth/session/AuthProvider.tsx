import { useEffect, useState, useSyncExternalStore, type ReactNode } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { createSession } from './session'
import { AuthContext } from './useAuth'

export function AuthProvider({ children }: { children: ReactNode }) {
    const cache = useQueryClient()
    const [session] = useState(() => createSession(cache))
    const state = useSyncExternalStore(session.subscribe, session.getSnapshot)
    const { login, logout, retry } = session

    useEffect(() => {
        const unsubscribe = session.listenForChanges()
        session.start()

        return unsubscribe
    }, [session])

    return (
        <AuthContext.Provider value={{ ...state, login, logout, retry }}>
            {children}
        </AuthContext.Provider>
    )
}
