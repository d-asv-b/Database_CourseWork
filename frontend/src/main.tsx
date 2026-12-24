import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { QueryClientProvider } from '@tanstack/react-query'
import { App } from '@/app/App'
import { queryClient } from '@/app/queryClient'
import { AuthProvider } from '@/features/auth/session/AuthProvider'
import { SessionBoundary } from '@/features/auth/session/SessionBoundary'
import '@/styles/globals.css'

createRoot(document.getElementById('root')!).render(
    <StrictMode>
        <QueryClientProvider client={queryClient}>
            <AuthProvider>
                <SessionBoundary>
                    <App />
                </SessionBoundary>
            </AuthProvider>
        </QueryClientProvider>
    </StrictMode>,
)
