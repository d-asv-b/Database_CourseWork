import { ExternalLink } from 'lucide-react'
import { apiBaseUrl } from '@/shared/config/env'
import { Button } from '@/shared/ui/button'

export function App() {
    const server = new URL(apiBaseUrl, window.location.origin)

    return (
        <main className="mx-auto max-w-xl px-4 py-12">
            <h1 className="mb-5 text-2xl font-semibold">Биржа</h1>
            <section className="space-y-4 rounded-md border bg-card p-5">
                <h2 className="font-medium">Подключение к серверу</h2>
                <code className="block text-sm break-all text-muted-foreground">{apiBaseUrl}</code>
                <div className="flex flex-wrap gap-3">
                    <Button asChild>
                        <a href={new URL('/health', server).href} target="_blank" rel="noreferrer">
                            Проверить сервер <ExternalLink />
                        </a>
                    </Button>
                    <Button asChild variant="outline">
                        <a href={new URL('/ready', server).href} target="_blank" rel="noreferrer">
                            Проверить готовность <ExternalLink />
                        </a>
                    </Button>
                </div>
            </section>
        </main>
    )
}
