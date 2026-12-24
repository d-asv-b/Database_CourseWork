import { Database, ExternalLink, Server } from 'lucide-react'
import { apiBaseUrl } from '@/shared/config/env'
import { Button } from '@/shared/ui/button'

const checks = [
    { path: '/health', label: 'Сервер', description: 'Доступность приложения', icon: Server },
    {
        path: '/ready',
        label: 'Готовность',
        description: 'Подключение к PostgreSQL',
        icon: Database,
    },
]

export function ConnectionPage() {
    const server = new URL(apiBaseUrl, window.location.origin)

    return (
        <section className="mx-auto max-w-3xl space-y-5">
            <title>Подключение к серверу · Биржа</title>
            <h1>Подключение к серверу</h1>
            <div className="divide-y rounded-xl border bg-card">
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1 px-5 py-4 text-sm">
                    <span className="text-muted-foreground">Адрес API</span>
                    <code className="break-all">{apiBaseUrl}</code>
                </div>
                {checks.map(({ path, label, description, icon: Icon }) => (
                    <div key={path} className="flex flex-wrap items-center gap-4 p-5">
                        <div className="flex items-center gap-3">
                            <Icon className="shrink-0 text-primary" aria-hidden size={20} />
                            <div>
                                <h2>{label}</h2>
                                <p className="text-sm text-muted-foreground">{description}</p>
                            </div>
                        </div>
                        <Button variant="outline" className="w-full sm:ml-auto sm:w-auto" asChild>
                            <a href={new URL(path, server).href} target="_blank" rel="noreferrer">
                                Открыть {path}
                                <ExternalLink />
                            </a>
                        </Button>
                    </div>
                ))}
            </div>
        </section>
    )
}
