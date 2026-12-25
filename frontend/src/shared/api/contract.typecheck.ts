import type { createApiClient } from './client'

// Этот блок проверяет ограничения контракта только при компиляции.
export function checkContract(api: ReturnType<typeof createApiClient>) {
    // @ts-expect-error Обновление токенов выполняется только через api.refresh().
    api.request('POST', '/auth/refresh')

    // @ts-expect-error Для профиля поддерживается только GET.
    api.request('POST', '/auth/me')

    // @ts-expect-error Нужен параметр пути.
    api.request('GET', '/orders/{id}')

    // @ts-expect-error Обязательное тело запроса.
    api.request('POST', '/auth/login')

    // @ts-expect-error Денежные значения нельзя передавать числами.
    api.request('POST', '/demo/echo', { body: { id: '1', amount: 1 } })

    // @ts-expect-error Перевод требует ключ идемпотентности.
    api.request('POST', '/transfers', {
        body: { asset_id: '1', direction: 'DEPOSIT', amount: '1' },
    })

    // @ts-expect-error Курсор называется before.
    api.request('GET', '/orders', { query: { after: '10' } })

    const path = { id: '42' }
    api.request('GET', '/markets/{id}/order-book', { path, query: { depth: 10 } })
    api.request('GET', '/markets/{id}/trades', { path, query: { limit: 20 } })

    // @ts-expect-error Глубина должна быть числом.
    api.request('GET', '/markets/{id}/order-book', { path, query: { depth: '10' } })

    // @ts-expect-error Для свечей обязательны интервал и диапазон времени.
    api.request('GET', '/markets/{id}/candles', { path })
}
