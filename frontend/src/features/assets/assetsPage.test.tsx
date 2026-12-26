// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AssetsPage } from '@/pages/admin/AssetsPage'
import { assetErrorMessage } from './errors'
import { marketKeys } from '@/features/market/hooks/queries'
import { ApiError } from '@/shared/api/error'
import type { Asset } from './types'

const mocks = vi.hoisted(() => ({ request: vi.fn() }))

vi.mock('@/features/auth/session/useAuth', () => ({
    useAuth: () => ({ request: mocks.request, user: { id: '1' } }),
}))

const catalogAssets: Asset[] = [
    { id: '1', symbol: 'BTC', name: 'Bitcoin', decimals: 8 },
    { id: '2', symbol: 'ETH', name: 'Ethereum', decimals: 18 },
]

interface RequestOptions {
    path?: { id?: string }
    body?: unknown
    query?: { after?: string }
}

type Handler = (options?: RequestOptions) => unknown

function stubRequest(handlers: Record<string, Handler>) {
    mocks.request.mockImplementation(async (method, endpoint, options) => {
        const handler = handlers[`${method} ${endpoint}`] ?? handlers[endpoint]
        if (!handler) {
            throw new Error(`unexpected ${method} ${endpoint}`)
        }

        return handler(options as RequestOptions | undefined)
    })
}

function catalog(items: Asset[] = catalogAssets) {
    return { items, next_after: null }
}

function makeClient() {
    return new QueryClient({
        defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    })
}

function stubMedia(desktop = true) {
    vi.stubGlobal('matchMedia', (query: string) => ({
        matches: desktop && query === '(min-width: 48rem)',
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
    }))
}

function renderAssets(client = makeClient()) {
    return {
        client,
        ...render(
            <QueryClientProvider client={client}>
                <AssetsPage />
            </QueryClientProvider>,
        ),
    }
}

beforeEach(() => {
    mocks.request.mockReset()
    stubMedia(true)
    document.title = ''
})

afterEach(() => {
    cleanup()
    vi.unstubAllGlobals()
})

describe('AssetsPage', () => {
    it('shows a loading state and then the asset table on wide screens', async () => {
        stubRequest({
            'GET /assets': () => catalog(),
        })
        renderAssets()

        expect(screen.getByRole('heading', { name: 'Активы', level: 2 })).toBeDefined()
        expect(screen.getByText('Загрузка активов…')).toBeDefined()

        const table = await screen.findByRole('table', { name: 'Справочник активов' })

        expect(within(table).getByText('BTC')).toBeDefined()
        expect(within(table).getByText('Bitcoin')).toBeDefined()
        expect(within(table).getByText('8')).toBeDefined()
        expect(within(table).getByText('ETH')).toBeDefined()
        expect(within(table).getByText('18')).toBeDefined()
        expect(within(table).getByRole('button', { name: 'Изменить BTC' })).toBeDefined()
        expect(screen.getByRole('button', { name: 'Создать актив' })).toBeDefined()
    })

    it('shows cards instead of a table on narrow screens', async () => {
        stubMedia(false)
        stubRequest({
            'GET /assets': () => catalog(),
        })
        renderAssets()

        const list = await screen.findByRole('list', { name: 'Справочник активов' })

        expect(screen.queryByRole('table')).toBeNull()
        expect(within(list).getByText('BTC')).toBeDefined()
        expect(within(list).getByText('Bitcoin')).toBeDefined()
        expect(within(list).getByText('8')).toBeDefined()
        expect(within(list).getAllByText('Точность')).toHaveLength(catalogAssets.length)
        expect(within(list).getByRole('button', { name: 'Изменить ETH' })).toBeDefined()
    })

    it('shows an empty catalog state without claiming there are no assets while loading', async () => {
        let finish!: (value: unknown) => void
        const pending = new Promise((resolve) => {
            finish = resolve
        })
        stubRequest({
            'GET /assets': () => pending,
        })
        renderAssets()

        expect(screen.getByText('Загрузка активов…')).toBeDefined()
        expect(screen.queryByText('В справочнике пока нет активов')).toBeNull()

        await act(async () => {
            finish(catalog([]))
        })

        expect(await screen.findByText('В справочнике пока нет активов')).toBeDefined()
        expect(screen.queryByText('Загрузка активов…')).toBeNull()
        expect(screen.queryByRole('table')).toBeNull()
        expect(screen.getByRole('button', { name: 'Создать актив' }).hasAttribute('disabled')).toBe(
            false,
        )
    })

    it('shows a load error, blocks duplicate retries while retrying, and loads after retry', async () => {
        let calls = 0
        let finishRetry!: (value: unknown) => void
        const retryPending = new Promise((resolve) => {
            finishRetry = resolve
        })
        stubRequest({
            'GET /assets': () => {
                calls += 1
                if (calls === 1) {
                    return Promise.reject(new ApiError(503, 'DB_UNAVAILABLE', 'unavailable'))
                }

                return retryPending
            },
        })
        const user = userEvent.setup()
        renderAssets()

        expect(await screen.findByText('Не удалось загрузить активы')).toBeDefined()
        expect(screen.queryByText('В справочнике пока нет активов')).toBeNull()
        const retry = screen.getByRole('button', { name: 'Повторить' })

        await user.click(retry)

        const busy = screen.getByRole('button', { name: 'Загрузка…' })
        expect(busy.hasAttribute('disabled')).toBe(true)
        fireEvent.click(busy)
        expect(calls).toBe(2)

        await act(async () => {
            finishRetry(catalog())
        })

        expect(await screen.findByRole('table', { name: 'Справочник активов' })).toBeDefined()
        expect(screen.queryByText('Не удалось загрузить активы')).toBeNull()
    })

    it('keeps stale rows visible when a refresh fails and retries without hiding them', async () => {
        const staleText = 'Не удалось обновить активы. Показаны последние известные данные.'
        let calls = 0
        let finishRetry!: (value: unknown) => void
        const retryPending = new Promise((resolve) => {
            finishRetry = resolve
        })
        stubRequest({
            'GET /assets': () => {
                calls += 1
                if (calls === 1) {
                    return catalog()
                }
                if (calls === 2) {
                    return Promise.reject(new ApiError(503, 'DB_UNAVAILABLE', 'unavailable'))
                }

                return retryPending
            },
        })
        const { client } = renderAssets()
        const user = userEvent.setup()

        expect(await screen.findByText('Bitcoin')).toBeDefined()

        await act(async () => {
            await client.invalidateQueries({ queryKey: marketKeys.assets() })
        })

        expect(await screen.findByText(staleText)).toBeDefined()
        expect(screen.getByText('Bitcoin')).toBeDefined()
        expect(screen.getByRole('button', { name: 'Изменить BTC' })).toBeDefined()

        await user.click(screen.getByRole('button', { name: 'Повторить' }))

        expect(calls).toBe(3)
        const busy = screen.getByRole('button', { name: 'Загрузка…' })
        expect(busy.hasAttribute('disabled')).toBe(true)
        expect(screen.getByText(staleText)).toBeDefined()
        expect(screen.getByText('Bitcoin')).toBeDefined()
        expect(screen.getByRole('button', { name: 'Изменить BTC' })).toBeDefined()
        expect(screen.queryByText('Не удалось загрузить активы')).toBeNull()

        fireEvent.click(busy)
        expect(calls).toBe(3)

        await act(async () => {
            finishRetry(
                catalog([
                    { id: '1', symbol: 'BTC', name: 'Bitcoin Retried', decimals: 8 },
                    { id: '2', symbol: 'ETH', name: 'Ethereum', decimals: 18 },
                ]),
            )
        })

        expect(await screen.findByText('Bitcoin Retried')).toBeDefined()
        await waitFor(() => {
            expect(screen.queryByText(staleText)).toBeNull()
        })
    })

    it('creates an asset in an inline form, locks controls while saving, and confirms success', async () => {
        const created: Asset = { id: '3', symbol: 'SOL', name: 'Solana', decimals: 9 }
        let resolvePost!: (value: Asset) => void
        const postPending = new Promise<Asset>((resolve) => {
            resolvePost = resolve
        })
        let body: unknown
        let getCalls = 0
        stubRequest({
            'GET /assets': () => {
                getCalls += 1
                return getCalls === 1 ? catalog() : catalog([...catalogAssets, created])
            },
            'POST /assets': (options) => {
                body = options?.body
                return postPending
            },
        })
        const user = userEvent.setup()
        renderAssets()

        expect(await screen.findByText('Bitcoin')).toBeDefined()
        const trigger = screen.getByRole('button', { name: 'Создать актив' })
        await user.click(trigger)

        const symbol = screen.getByLabelText('Символ') as HTMLInputElement
        expect(document.activeElement).toBe(symbol)
        expect(symbol.readOnly).toBe(false)
        await user.type(symbol, 'SOL')
        await user.type(screen.getByLabelText('Название'), 'Solana')
        await user.type(screen.getByLabelText('Точность'), '9')
        await user.click(screen.getByRole('button', { name: 'Сохранить' }))

        await waitFor(() => {
            expect(body).toEqual({ symbol: 'SOL', name: 'Solana', decimals: 9 })
        })
        expect(screen.getByText('Сохранение…')).toBeDefined()
        expect(screen.getByRole('button', { name: 'Сохранить' }).hasAttribute('disabled')).toBe(
            true,
        )
        expect(screen.getByRole('button', { name: 'Отмена' }).hasAttribute('disabled')).toBe(true)
        expect(trigger.hasAttribute('disabled')).toBe(true)
        expect(screen.getByLabelText('Символ').hasAttribute('disabled')).toBe(true)

        fireEvent.click(screen.getByRole('button', { name: 'Изменить ETH' }))
        fireEvent.click(screen.getByRole('button', { name: 'Отмена' }))
        expect((screen.getByLabelText('Название') as HTMLInputElement).value).toBe('Solana')
        expect(screen.queryByText(/создан/)).toBeNull()

        await act(async () => {
            resolvePost(created)
        })

        expect(await screen.findByText('Актив SOL создан')).toBeDefined()
        expect(screen.queryByLabelText('Символ')).toBeNull()
        expect(await screen.findByText('Solana')).toBeDefined()
        await waitFor(() => {
            expect(document.activeElement).toBe(trigger)
        })
    })

    it('edits an asset with a read-only symbol and keeps data after an error before retry', async () => {
        const failure = new ApiError(409, 'ASSET_PRECISION_IN_USE', 'precision is fixed')
        const updated: Asset = { id: '1', symbol: 'BTC', name: 'Bitcoin Updated', decimals: 10 }
        let resolveRetry!: (value: Asset) => void
        const retryPending = new Promise<Asset>((resolve) => {
            resolveRetry = resolve
        })
        let putCalls = 0
        let lastOptions: RequestOptions | undefined
        stubRequest({
            'GET /assets': () => catalog(),
            'PUT /assets/{id}': (options) => {
                putCalls += 1
                lastOptions = options
                return putCalls === 1 ? Promise.reject(failure) : retryPending
            },
        })
        const user = userEvent.setup()
        renderAssets()

        expect(await screen.findByText('Bitcoin')).toBeDefined()
        const trigger = screen.getByRole('button', { name: 'Изменить BTC' })
        await user.click(trigger)

        const symbol = screen.getByLabelText('Символ') as HTMLInputElement
        const name = screen.getByLabelText('Название') as HTMLInputElement
        const decimals = screen.getByLabelText('Точность') as HTMLInputElement
        expect(symbol.readOnly).toBe(true)
        expect(symbol.value).toBe('BTC')
        expect(name.value).toBe('Bitcoin')
        expect(decimals.value).toBe('8')
        expect(document.activeElement).toBe(name)

        await user.clear(name)
        await user.type(name, 'Bitcoin Updated')
        await user.clear(decimals)
        await user.type(decimals, '10')
        await user.click(screen.getByRole('button', { name: 'Сохранить' }))

        const alert = await screen.findByRole('alert')
        expect(alert.textContent).toBe(assetErrorMessage(failure, 'edit'))
        expect(alert.textContent).toContain('Точность актива нельзя изменить')
        expect(putCalls).toBe(1)
        expect(lastOptions?.path).toEqual({ id: '1' })
        expect(lastOptions?.body).toEqual({ name: 'Bitcoin Updated', decimals: 10 })
        expect((screen.getByLabelText('Название') as HTMLInputElement).value).toBe(
            'Bitcoin Updated',
        )
        expect((screen.getByLabelText('Точность') as HTMLInputElement).value).toBe('10')
        expect(screen.getByRole('button', { name: 'Сохранить' }).hasAttribute('disabled')).toBe(
            false,
        )
        expect(screen.queryByText(/сохранён/)).toBeNull()

        await user.click(screen.getByRole('button', { name: 'Сохранить' }))

        await waitFor(() => {
            expect(putCalls).toBe(2)
        })
        expect(screen.getByRole('button', { name: 'Изменить BTC' }).hasAttribute('disabled')).toBe(
            true,
        )
        fireEvent.click(screen.getByRole('button', { name: 'Изменить ETH' }))
        expect((screen.getByLabelText('Название') as HTMLInputElement).value).toBe(
            'Bitcoin Updated',
        )

        await act(async () => {
            resolveRetry(updated)
        })

        expect(await screen.findByText('Актив BTC сохранён')).toBeDefined()
        expect(screen.queryByLabelText('Название')).toBeNull()
        await waitFor(() => {
            expect(document.activeElement).toBe(trigger)
        })
    })

    it('reports a taken symbol when creating an asset conflicts and keeps the form open', async () => {
        const failure = new ApiError(409, 'CONFLICT', 'duplicate key value')
        stubRequest({
            'GET /assets': () => catalog(),
            'POST /assets': () => Promise.reject(failure),
        })
        const user = userEvent.setup()
        renderAssets()

        expect(await screen.findByText('Bitcoin')).toBeDefined()
        await user.click(screen.getByRole('button', { name: 'Создать актив' }))
        await user.type(screen.getByLabelText('Символ'), 'BTC')
        await user.type(screen.getByLabelText('Название'), 'Bitcoin Copy')
        await user.type(screen.getByLabelText('Точность'), '8')
        await user.click(screen.getByRole('button', { name: 'Сохранить' }))

        const alert = await screen.findByRole('alert')

        expect(alert.textContent).toBe(assetErrorMessage(failure, 'create'))
        expect(alert.textContent).toContain('Символ уже занят')
        expect(alert.textContent).not.toMatch(/повтор/i)
        expect((screen.getByLabelText('Символ') as HTMLInputElement).value).toBe('BTC')
        expect((screen.getByLabelText('Название') as HTMLInputElement).value).toBe('Bitcoin Copy')
    })

    it('does not render its own document title', async () => {
        stubRequest({
            'GET /assets': () => catalog(),
        })
        renderAssets()

        expect(await screen.findByText('Bitcoin')).toBeDefined()
        expect(document.title).toBe('')
    })

    it('validates fields without sending a save request', async () => {
        stubRequest({
            'GET /assets': () => catalog(),
        })
        const user = userEvent.setup()
        renderAssets()

        expect(await screen.findByText('Bitcoin')).toBeDefined()
        await user.click(screen.getByRole('button', { name: 'Создать актив' }))
        await user.click(screen.getByRole('button', { name: 'Сохранить' }))

        expect(mocks.request).toHaveBeenCalledTimes(1)
        expect(screen.getByLabelText('Символ').getAttribute('aria-invalid')).toBe('true')
        expect(screen.getByLabelText('Название').getAttribute('aria-invalid')).toBe('true')
        expect(screen.getByLabelText('Точность').getAttribute('aria-invalid')).toBe('true')
    })

    it('cancels editing, returns focus, and opens a clean form next time', async () => {
        stubRequest({
            'GET /assets': () => catalog(),
        })
        const user = userEvent.setup()
        renderAssets()

        expect(await screen.findByText('Bitcoin')).toBeDefined()
        const trigger = screen.getByRole('button', { name: 'Изменить BTC' })
        await user.click(trigger)
        const name = screen.getByLabelText('Название') as HTMLInputElement
        await user.type(name, ' Plus')
        expect(name.value).toBe('Bitcoin Plus')

        await user.click(screen.getByRole('button', { name: 'Отмена' }))

        expect(screen.queryByLabelText('Название')).toBeNull()
        expect(document.activeElement).toBe(trigger)

        await user.click(screen.getByRole('button', { name: 'Создать актив' }))
        expect((screen.getByLabelText('Символ') as HTMLInputElement).value).toBe('')
        expect((screen.getByLabelText('Название') as HTMLInputElement).value).toBe('')
        expect((screen.getByLabelText('Точность') as HTMLInputElement).value).toBe('')
        expect(screen.queryByRole('alert')).toBeNull()
        expect(mocks.request).toHaveBeenCalledTimes(1)
    })
})
