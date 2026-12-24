import { Link } from 'react-router'
import { Button } from '@/shared/ui/button'

interface SectionPageProps {
    title: string
    description: string
    code?: 403 | 404
}

export function SectionPage({ title, description, code }: SectionPageProps) {
    return (
        <section className="mx-auto max-w-3xl space-y-4">
            <title>{`${title} · Биржа`}</title>
            <h1>
                {code && `${code} · `}
                {title}
            </h1>
            <p className="text-muted-foreground">{description}</p>
            {code && (
                <Button variant="outline" asChild>
                    <Link to="/">На главную</Link>
                </Button>
            )}
        </section>
    )
}
