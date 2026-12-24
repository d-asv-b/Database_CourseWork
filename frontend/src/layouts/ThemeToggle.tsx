import { Moon, Sun } from 'lucide-react'
import { useTheme } from '@/shared/theme'
import { Button } from '@/shared/ui/button'

export function ThemeToggle() {
    const { theme, setTheme } = useTheme()
    const dark = theme === 'dark'
    const label = dark ? 'Включить светлую тему' : 'Включить тёмную тему'
    const Icon = dark ? Sun : Moon

    return (
        <Button
            variant="ghost"
            size="icon"
            aria-label={label}
            title={label}
            onClick={() => setTheme(dark ? 'light' : 'dark')}
        >
            <Icon aria-hidden />
        </Button>
    )
}
