import { expectTypeOf } from 'vitest'
import type { createApiClient } from './client'

// Этот блок проверяет ограничения контракта только при компиляции.
export async function checkContract(api: ReturnType<typeof createApiClient>) {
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

    const range = {
        interval: '1m',
        from: '2025-01-01T00:00:00Z',
        to: '2025-01-01T00:03:00Z',
    } as const

    const trades = await api.request('GET', '/admin/analytics/trades', {
        query: { ...range, market_id: '900', limit: 10, offset: 0 },
    })
    const orders = await api.request('GET', '/admin/analytics/orders', {
        query: { ...range, interval: '4h' },
    })
    const transfers = await api.request('GET', '/admin/analytics/transfers', {
        query: { ...range, interval: '1d' },
    })
    const book = await api.request('GET', '/admin/analytics/book', {
        query: { market_id: '900', limit: 50 },
    })
    await api.request('GET', '/admin/analytics/book')

    const tradesItem = trades.items[0]!
    expectTypeOf(tradesItem.market_id).toEqualTypeOf<string>()
    expectTypeOf(tradesItem.turnover).toEqualTypeOf<string>()

    expectTypeOf(orders.items[0]!.avg_lifetime_seconds).toEqualTypeOf<string>()

    const transfersItem = transfers.items[0]!
    expectTypeOf(transfersItem.asset_id).toEqualTypeOf<string>()
    expectTypeOf(transfersItem.amount).toEqualTypeOf<string>()

    const bookItem = book.items[0]!
    expectTypeOf(bookItem.market_id).toEqualTypeOf<string>()
    expectTypeOf(bookItem.best_bid).toEqualTypeOf<string | null>()
    expectTypeOf(bookItem.best_ask).toEqualTypeOf<string | null>()
    expectTypeOf(bookItem.spread).toEqualTypeOf<string | null>()
    expectTypeOf(bookItem.bid_depth).toEqualTypeOf<string>()

    // @ts-expect-error Для trades обязательны интервал и границы времени.
    api.request('GET', '/admin/analytics/trades', { query: { interval: '1m' } })

    // @ts-expect-error Интервал отчёта должен поддерживаться.
    api.request('GET', '/admin/analytics/orders', { query: { ...range, interval: '2m' } })

    // @ts-expect-error Для transfers обязательны интервал и границы времени.
    api.request('GET', '/admin/analytics/transfers', { query: { from: range.from, to: range.to } })

    // @ts-expect-error Для transfers фильтр market_id запрещён.
    api.request('GET', '/admin/analytics/transfers', { query: { ...range, market_id: '900' } })

    // @ts-expect-error Для book временные параметры запрещены.
    api.request('GET', '/admin/analytics/book', { query: { interval: '1m' } })

    // @ts-expect-error Для book временные параметры запрещены.
    api.request('GET', '/admin/analytics/book', { query: { from: range.from, to: range.to } })

    // @ts-expect-error Идентификатор рынка передаётся строкой.
    api.request('GET', '/admin/analytics/book', { query: { market_id: 900 } })

    // @ts-expect-error Отчёты доступны только через GET.
    api.request('POST', '/admin/analytics/book')
}
