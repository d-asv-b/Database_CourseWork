import { useState } from 'react'
import { ThemeContext, type Theme } from '@/shared/theme'
import { BrowserRouter } from 'react-router'
import { AppRoutes } from './router'

export function App() {
    const [theme, updateTheme] = useState<Theme>(() =>
        document.documentElement.classList.contains('dark') ? 'dark' : 'light',
    )

    function setTheme(next: Theme) {
        document.documentElement.classList.toggle('dark', next === 'dark')
        updateTheme(next)

        try {
            localStorage.setItem('exchange.theme', next)
        } catch {
            // При запрете Web Storage выбор действует до перезагрузки.
        }
    }

    return (
        <BrowserRouter>
            <ThemeContext.Provider value={{ theme, setTheme }}>
                <AppRoutes />
            </ThemeContext.Provider>
        </BrowserRouter>
    )
}
