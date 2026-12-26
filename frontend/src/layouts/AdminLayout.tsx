import { NavLink, Outlet } from 'react-router'
import { availableAdminSections } from '@/features/auth/permissions'
import { useAuth } from '@/features/auth/session/useAuth'
import { cn } from '@/shared/utils'

export function AdminLayout() {
    const { user } = useAuth()
    const sections = user ? availableAdminSections(user) : []

    return (
        <section className="space-y-6">
            <title>Управление · Биржа</title>
            <h1>Управление</h1>
            <nav
                aria-label="Разделы управления"
                className={cn(
                    'flex gap-1 overflow-x-auto border-b',
                    'md:flex-wrap md:overflow-visible',
                )}
            >
                {sections.map((section) => (
                    <NavLink
                        key={section.path}
                        to={section.path}
                        end
                        className={cn(
                            'flex h-11 shrink-0 items-center px-3',
                            'border-b-2 border-transparent',
                            'text-sm font-medium text-muted-foreground',
                            'transition-colors hover:text-foreground',
                            'aria-[current=page]:border-primary',
                            'aria-[current=page]:text-primary',
                        )}
                    >
                        {section.label}
                    </NavLink>
                ))}
            </nav>
            <Outlet />
        </section>
    )
}

export function AdminSectionStub({ title }: { title: string }) {
    return (
        <section className="space-y-2">
            <h2>{title}</h2>
            <p className="text-muted-foreground">Раздел находится в разработке.</p>
        </section>
    )
}
