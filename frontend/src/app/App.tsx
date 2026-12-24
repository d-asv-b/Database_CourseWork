import { BrowserRouter, Route, Routes } from 'react-router'
import { AuthLayout } from '@/layouts/AuthLayout'
import { MainLayout } from '@/layouts/MainLayout'
import { ConnectionPage } from '@/pages/ConnectionPage'
import { SectionPage } from '@/pages/SectionPage'
import { AuthPreview } from '@/pages/AuthPreview'

export function App() {
    return (
        <BrowserRouter>
            <Routes>
                <Route element={<MainLayout />}>
                    <Route index element={<ConnectionPage />} />
                    <Route
                        path="trade"
                        element={
                            <SectionPage
                                title="Торговый терминал"
                                description="Здесь появятся график, стакан и управление ордерами."
                            />
                        }
                    />
                    <Route
                        path="wallet"
                        element={
                            <SectionPage
                                title="Кошелёк"
                                description="Здесь появятся балансы активов и история операций."
                            />
                        }
                    />
                    <Route
                        path="*"
                        element={
                            <SectionPage
                                title="Страница не найдена"
                                description="Проверьте адрес или выберите раздел в меню."
                            />
                        }
                    />
                </Route>
                <Route element={<AuthLayout />}>
                    <Route path="login" element={<AuthPreview mode="login" />} />
                    <Route path="register" element={<AuthPreview mode="register" />} />
                </Route>
            </Routes>
        </BrowserRouter>
    )
}
