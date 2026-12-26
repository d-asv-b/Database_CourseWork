// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Account } from '@/features/accounts/types'
import { makeAccount, stubMedia } from '@/features/accounts/testHelpers'
import { TransferHistory } from './components/TransferHistory'
import type { Transfer } from './types'

interface HistoryState {
    items: Transfer[]
    isPending: boolean
    isError: boolean
    isFetching: boolean
    isFetchingNextPage: boolean
    isFetchNextPageError: boolean
    hasNextPage: boolean
    refetch: ReturnType<typeof vi.fn<() => Promise<void>>>
    fetchNextPage: ReturnType<typeof vi.fn<() => Promise<void>>>
}

const history = vi.hoisted(() => ({
    current: null as HistoryState | null,
}))

vi.mock('@/features/transfers/hooks/queries', () => ({
    useTransferHistory: () => history.current,
}))

const longKey = `request-key-${'0123456789'.repeat(24)}`

function makeHistoryTransfer(overrides: Partial<Transfer> = {}): Transfer {
    return {
        id: '1',
        account_id: '10',
        asset_id: '1',
        amount: '10.500',
        direction: 'DEPOSIT',
        request_key: longKey,
        status: 'COMPLETED',
        created_at: '2026-01-02T03:04:05Z',
        completed_at: '2026-01-02T03:04:06Z',
        ...overrides,
    }
}

const accounts: readonly Account[] = [
    makeAccount({ id: '10', asset_id: '1', symbol: 'BTC' }),
    makeAccount({ id: '11', asset_id: '2', symbol: 'USDT' }),
]

function setHistory(overrides: Partial<HistoryState> = {}) {
    history.current = {
        items: [],
        isPending: false,
        isError: false,
        isFetching: false,
        isFetchingNextPage: false,
        isFetchNextPageError: false,
        hasNextPage: false,
        refetch: vi.fn(async () => {}),
        fetchNextPage: vi.fn(async () => {}),
        ...overrides,
    }
    return history.current
}

function renderHistory(state: Partial<HistoryState> = {}) {
    const value = setHistory(state)
    const view = render(<TransferHistory accounts={accounts} />)

    return {
        ...view,
        query: value,
        update(next: Partial<HistoryState>) {
            history.current = { ...(history.current ?? value), ...next }
            view.rerender(<TransferHistory accounts={accounts} />)
        },
    }
}

function rowOf(id: string) {
    const button = screen.getByRole('button', { name: `Подробности перевода ${id}` })
    const row = button.closest('tr')

    if (!row) {
        throw new Error(`Нет строки перевода ${id}`)
    }

    return row as HTMLTableRowElement
}

function detailValue(scope: HTMLElement, label: string) {
    const term = within(scope).getByText(label, { selector: 'dt' })
    return term.nextElementSibling?.textContent
}

function setClipboard(writeText: (() => Promise<void>) | undefined) {
    Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: writeText === undefined ? undefined : { writeText },
    })
}

const originalClipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard')

beforeEach(() => {
    stubMedia(true)
})

afterEach(() => {
    cleanup()
    vi.unstubAllGlobals()
    if (originalClipboard) {
        Object.defineProperty(navigator, 'clipboard', originalClipboard)
    } else {
        Reflect.deleteProperty(navigator, 'clipboard')
    }
})

describe('TransferHistory', () => {
    it('renders exact desktop rows with signed completed amounts and neutral rejected amounts', () => {
        const large = '12345678901234567890.12345678901234567891'
        renderHistory({
            items: [
                makeHistoryTransfer({ id: '101', asset_id: '1', amount: large }),
                makeHistoryTransfer({
                    id: '102',
                    asset_id: '2',
                    direction: 'WITHDRAW',
                    amount: '7.50',
                }),
                makeHistoryTransfer({
                    id: '103',
                    asset_id: '99',
                    direction: 'DEPOSIT',
                    amount: '5.00',
                    status: 'REJECTED',
                    completed_at: null,
                }),
            ],
        })

        const section = screen.getByRole('region', { name: 'История переводов' })
        expect(within(section).getByRole('heading', { name: 'История переводов' })).toBeDefined()
        expect(within(section).getByRole('table', { name: 'История переводов' })).toBeDefined()

        const deposit = rowOf('101')
        expect(within(deposit).getByText('Пополнение')).toBeDefined()
        expect(within(deposit).getByText('BTC')).toBeDefined()
        const depositAmount = within(deposit).getByText(`+${large}`)
        expect(depositAmount).toBeDefined()
        expect(depositAmount.classList.contains('whitespace-nowrap')).toBe(true)
        expect(depositAmount.classList.contains('wrap-anywhere')).toBe(false)
        expect(within(deposit).getByText('Выполнено')).toBeDefined()
        expect(deposit.querySelector('time')?.getAttribute('datetime')).toBe('2026-01-02T03:04:05Z')

        const withdraw = rowOf('102')
        expect(within(withdraw).getByText('Снятие')).toBeDefined()
        expect(within(withdraw).getByText('USDT')).toBeDefined()
        expect(within(withdraw).getByText('−7.5')).toBeDefined()

        const rejected = rowOf('103')
        expect(within(rejected).getByText('Отклонено')).toBeDefined()
        expect(within(rejected).getByText('99')).toBeDefined()
        expect(within(rejected).getByText('5')).toBeDefined()
        expect(within(rejected).queryByText('+5')).toBeNull()
        expect(within(rejected).queryByText('−5')).toBeNull()
    })

    it('renders cards on narrow screens and keeps long values inside the page', async () => {
        stubMedia(false)
        const user = userEvent.setup()
        const large = '99999999999999999999.99999999999999999999'
        const longId = '9223372036854775807'
        renderHistory({
            items: [
                makeHistoryTransfer({
                    id: longId,
                    amount: large,
                    request_key: longKey,
                }),
            ],
        })

        const section = screen.getByRole('region', { name: 'История переводов' })
        expect(within(section).queryByRole('table')).toBeNull()
        const list = within(section).getByRole('list', { name: 'История переводов' })
        const cardAmount = within(list).getByText(`+${large}`)
        expect(cardAmount).toBeDefined()
        expect(cardAmount.classList.contains('wrap-anywhere')).toBe(true)
        expect(cardAmount.classList.contains('whitespace-nowrap')).toBe(false)
        expect(within(list).getByText('BTC')).toBeDefined()

        await user.click(
            within(list).getByRole('button', { name: `Подробности перевода ${longId}` }),
        )
        const details = within(list).getByRole('region', {
            name: `Детали перевода ${longId}`,
        })
        const key = within(details).getByText(longKey)
        expect(key.classList.contains('wrap-anywhere')).toBe(true)
        expect(details.classList.contains('min-w-0')).toBe(true)
    })

    it('opens inline details immediately under the row with keyboard and full transfer data', async () => {
        const user = userEvent.setup()
        const transfer = makeHistoryTransfer({
            id: '42',
            account_id: '777',
            asset_id: '2',
            direction: 'WITHDRAW',
            amount: '12.3400',
            request_key: longKey,
        })
        renderHistory({ items: [transfer, makeHistoryTransfer({ id: '43' })] })

        const trigger = screen.getByRole('button', { name: 'Подробности перевода 42' })
        expect(trigger.getAttribute('aria-expanded')).toBe('false')
        expect(trigger.hasAttribute('aria-controls')).toBe(false)

        trigger.focus()
        await user.keyboard('{Enter}')
        expect(trigger.getAttribute('aria-expanded')).toBe('true')
        const detailsId = trigger.getAttribute('aria-controls')
        expect(detailsId).not.toBeNull()
        const details = document.getElementById(detailsId ?? '')
        expect(details).not.toBeNull()
        if (!details) {
            throw new Error('Нет раскрытых деталей перевода')
        }

        expect(screen.getByRole('region', { name: 'Детали перевода 42' })).toBe(details)
        const row = rowOf('42')
        expect(row.nextElementSibling?.contains(details)).toBe(true)
        expect(detailValue(details, 'ID')).toBe('42')
        expect(detailValue(details, 'ID счёта')).toBe('777')
        expect(detailValue(details, 'Актив')).toBe('USDT')
        expect(detailValue(details, 'Направление')).toBe('Снятие')
        expect(detailValue(details, 'Сумма')).toBe('12.34')
        expect(detailValue(details, 'Статус')).toBe('Выполнено')
        expect(within(details).getByText(longKey)).toBeDefined()
        const times = details.querySelectorAll('time')
        expect(times).toHaveLength(2)
        expect(times[0]?.getAttribute('datetime')).toBe(transfer.created_at)
        expect(times[1]?.getAttribute('datetime')).toBe(transfer.completed_at)

        await user.click(trigger)
        expect(trigger.getAttribute('aria-expanded')).toBe('false')
        expect(screen.queryByRole('region', { name: 'Детали перевода 42' })).toBeNull()
    })

    it('shows a dash for a missing completion time of a rejected transfer', async () => {
        const user = userEvent.setup()
        renderHistory({
            items: [
                makeHistoryTransfer({
                    id: '7',
                    status: 'REJECTED',
                    completed_at: null,
                }),
            ],
        })

        await user.click(screen.getByRole('button', { name: 'Подробности перевода 7' }))
        const details = screen.getByRole('region', { name: 'Детали перевода 7' })
        expect(detailValue(details, 'Завершён')).toBe('—')
        expect(details.querySelectorAll('time')).toHaveLength(1)
    })

    it('shows loading, empty and retryable initial error states', async () => {
        const user = userEvent.setup()
        const view = renderHistory({ isPending: true })
        expect(screen.getByText('Загрузка истории переводов…')).toBeDefined()
        expect(screen.queryByRole('table')).toBeNull()

        view.update({ isPending: false, isError: true })
        const alert = screen.getByRole('alert')
        expect(alert.textContent).toContain('Не удалось загрузить историю переводов')
        const retry = screen.getByRole('button', { name: 'Повторить загрузку' })
        view.update({ isError: true, isFetching: true })
        expect(retry.hasAttribute('disabled')).toBe(true)
        view.update({ isFetching: false })

        await user.click(retry)
        expect(view.query.refetch).toHaveBeenCalledTimes(1)

        view.update({ isPending: false, isError: false, items: [] })
        expect(screen.getByText('История переводов пуста')).toBeDefined()
        expect(screen.queryByRole('table')).toBeNull()
    })

    it('refetches with the refresh button and preserves rows on a stale error', async () => {
        const user = userEvent.setup()
        const view = renderHistory({
            items: [makeHistoryTransfer({ id: '1' })],
            hasNextPage: true,
        })

        await user.click(screen.getByRole('button', { name: 'Обновить' }))
        expect(view.query.refetch).toHaveBeenCalledTimes(1)

        view.update({ isError: true, isFetchNextPageError: false })
        expect(screen.getByRole('alert').textContent).toContain('Не удалось обновить историю')
        expect(screen.getByRole('button', { name: 'Подробности перевода 1' })).toBeDefined()
        expect(screen.getByRole('button', { name: 'Загрузить ещё' })).toBeDefined()
    })

    it('keeps loaded rows on a next-page error and retries only the next page', async () => {
        const user = userEvent.setup()
        const view = renderHistory({
            items: [makeHistoryTransfer({ id: '1' })],
            hasNextPage: true,
            isError: true,
            isFetchNextPageError: true,
        })

        const alert = screen.getByRole('alert')
        expect(alert.textContent).toContain('Не удалось загрузить следующую страницу')
        expect(alert.textContent).not.toContain('Показаны последние известные данные')
        expect(screen.getByRole('button', { name: 'Подробности перевода 1' })).toBeDefined()
        expect(screen.queryByRole('button', { name: 'Загрузить ещё' })).toBeNull()

        await user.click(within(alert).getByRole('button', { name: 'Повторить загрузку' }))
        expect(view.query.fetchNextPage).toHaveBeenCalledTimes(1)
        expect(view.query.refetch).not.toHaveBeenCalled()
    })

    it('loads the next page only while it exists and locks the button while loading', async () => {
        const user = userEvent.setup()
        const view = renderHistory({
            items: [makeHistoryTransfer({ id: '1' })],
            hasNextPage: true,
        })

        await user.click(screen.getByRole('button', { name: 'Загрузить ещё' }))
        expect(view.query.fetchNextPage).toHaveBeenCalledTimes(1)

        view.update({ isFetching: true, isFetchingNextPage: true })
        const loading = screen.getByRole('button', { name: 'Загрузить ещё' })
        expect(loading.hasAttribute('disabled')).toBe(true)
        expect(screen.getByText('Загрузка следующей страницы…')).toBeDefined()
        await user.click(loading)
        expect(view.query.fetchNextPage).toHaveBeenCalledTimes(1)

        view.update({ hasNextPage: false, isFetching: false, isFetchingNextPage: false })
        expect(screen.queryByRole('button', { name: 'Загрузить ещё' })).toBeNull()
    })

    it('copies the whole request key and reports clipboard failures', async () => {
        const user = userEvent.setup()
        const transfer = makeHistoryTransfer({ id: '5', request_key: longKey })
        renderHistory({ items: [transfer] })
        await user.click(screen.getByRole('button', { name: 'Подробности перевода 5' }))
        const details = screen.getByRole('region', { name: 'Детали перевода 5' })
        const copy = within(details).getByRole('button', { name: 'Скопировать ключ' })

        const writeText = vi.fn(async () => {})
        setClipboard(writeText)
        fireEvent.click(copy)
        await waitFor(() => {
            expect(writeText).toHaveBeenCalledWith(longKey)
        })
        expect(within(details).getByRole('status').textContent).toBe('Ключ скопирован')

        const failure = vi.fn(async () => {
            throw new Error('denied')
        })
        setClipboard(failure)
        fireEvent.click(copy)
        expect((await within(details).findByRole('alert')).textContent).toBe(
            'Не удалось скопировать ключ',
        )
        expect(within(details).queryByText('Ключ скопирован')).toBeNull()

        setClipboard(undefined)
        fireEvent.click(copy)
        await waitFor(() => {
            expect(within(details).getByRole('alert').textContent).toBe(
                'Не удалось скопировать ключ',
            )
        })
    })
})
