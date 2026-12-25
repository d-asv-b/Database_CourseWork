import { lazy, Suspense } from 'react'
import { Navigate, Route, Routes } from 'react-router'
import { SessionBoundary } from '@/features/auth/session/SessionBoundary'
import { AuthLayout } from '@/layouts/AuthLayout'
import { MainLayout } from '@/layouts/MainLayout'
import { ConnectionPage } from '@/pages/ConnectionPage'
import { SettingsPage } from '@/pages/SettingsPage'
import { SectionPage } from '@/pages/SectionPage'
import { TradePage } from '@/pages/TradePage'
import { canAccessAdmin } from '@/features/auth/permissions'
import { RequireAuth, RequireGuest, RequirePermission } from './guards'

const LoginPage = lazy(() => import('@/pages/LoginPage'))
const RegisterPage = lazy(() => import('@/pages/RegisterPage'))
const WalletPage = lazy(() =>
    import('@/pages/WalletPage').then((module) => ({ default: module.WalletPage })),
)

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
                            <Route
                                path="admin"
                                element={
                                    <SectionPage
                                        title="Администрирование"
                                        description="Здесь появятся инструменты управления биржей."
                                    />
                                }
                            />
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
