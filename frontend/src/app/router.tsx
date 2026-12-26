import { lazy, Suspense, type ComponentType } from 'react'
import { Navigate, Route, Routes } from 'react-router'
import { adminSections, availableAdminSections, canAccessAdmin } from '@/features/auth/permissions'
import { SessionBoundary } from '@/features/auth/session/SessionBoundary'
import { useAuth } from '@/features/auth/session/useAuth'
import { AdminLayout, AdminSectionStub } from '@/layouts/AdminLayout'
import { AuthLayout } from '@/layouts/AuthLayout'
import { MainLayout } from '@/layouts/MainLayout'
import { ConnectionPage } from '@/pages/ConnectionPage'
import { SettingsPage } from '@/pages/SettingsPage'
import { AssetsPage } from '@/pages/admin/AssetsPage'
import { MarketsPage } from '@/pages/admin/MarketsPage'
import { SectionPage } from '@/pages/SectionPage'
import { TradePage } from '@/pages/TradePage'
import { RequireAuth, RequireGuest, RequirePermission } from './guards'

const LoginPage = lazy(() => import('@/pages/LoginPage'))
const RegisterPage = lazy(() => import('@/pages/RegisterPage'))
const WalletPage = lazy(() =>
    import('@/pages/WalletPage').then((module) => ({ default: module.WalletPage })),
)

// Реальные страницы разделов; остальные разделы пока получают заглушку.
const adminPages: Readonly<Partial<Record<string, ComponentType>>> = {
    assets: AssetsPage,
    markets: MarketsPage,
}

function AdminIndex() {
    const { user } = useAuth()
    const sections = user ? availableAdminSections(user) : []
    const first = sections[0]

    if (!first) {
        return <Navigate to="/403" replace />
    }

    return <Navigate to={`/admin/${first.path}`} replace />
}

export function AppRoutes() {
    return (
        <Routes>
            <Route index element={<Navigate to="/trade" replace />} />
            <Route element={<SessionBoundary allowPending />}>
                <Route element={<MainLayout terminal />}>
                    <Route path="trade" element={<TradePage />} />
                </Route>
            </Route>
            <Route element={<SessionBoundary allowRestoreError />}>
                <Route element={<MainLayout />}>
                    <Route path="server" element={<ConnectionPage />} />
                </Route>
            </Route>
            <Route element={<SessionBoundary />}>
                <Route element={<RequireAuth />}>
                    <Route element={<MainLayout />}>
                        <Route path="settings" element={<SettingsPage />} />
                        <Route element={<RequirePermission check={canAccessAdmin} />}>
                            <Route path="admin" element={<AdminLayout />}>
                                <Route index element={<AdminIndex />} />
                                {adminSections.map((section) => {
                                    const Page = adminPages[section.path]

                                    return (
                                        <Route
                                            key={section.path}
                                            element={
                                                <RequirePermission check={section.canAccess} />
                                            }
                                        >
                                            <Route
                                                path={section.path}
                                                element={
                                                    Page ? (
                                                        <Page />
                                                    ) : (
                                                        <AdminSectionStub title={section.label} />
                                                    )
                                                }
                                            />
                                        </Route>
                                    )
                                })}
                            </Route>
                        </Route>
                        <Route
                            path="wallet"
                            element={
                                <Suspense fallback={<p role="status">Загрузка кошелька…</p>}>
                                    <WalletPage />
                                </Suspense>
                            }
                        />
                    </Route>
                </Route>
                <Route element={<MainLayout />}>
                    <Route
                        path="403"
                        element={
                            <SectionPage
                                code={403}
                                title="Доступ запрещён"
                                description="У вас нет прав для просмотра этого раздела."
                            />
                        }
                    />
                    <Route
                        path="*"
                        element={
                            <SectionPage
                                code={404}
                                title="Страница не найдена"
                                description="Проверьте адрес или выберите раздел в меню."
                            />
                        }
                    />
                </Route>
                <Route element={<RequireGuest />}>
                    <Route element={<AuthLayout />}>
                        <Route path="login" element={<LoginPage />} />
                        <Route path="register" element={<RegisterPage />} />
                    </Route>
                </Route>
            </Route>
        </Routes>
    )
}
