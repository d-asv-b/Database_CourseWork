import { Link } from 'react-router'
import { Button } from '@/shared/ui/button'

export function SectionPage({ title, description }: { title: string; description: string }) {
    return (
        <section className="mx-auto max-w-3xl space-y-4">
            <title>{`${title} · Биржа`}</title>
            <h1>{title}</h1>
            <p className="text-muted-foreground">{description}</p>
            <Button variant="outline" asChild>
                <Link to="/">На главную</Link>
            </Button>
        </section>
    )
}
