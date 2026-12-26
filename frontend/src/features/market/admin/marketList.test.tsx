// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Asset, Market } from './types'
import { DeactivateMarketDialog } from './DeactivateMarketDialog'
import { MarketList, marketLabel } from './MarketList'

const assets: Asset[] = [
    { id: '1', symbol: 'BTC', name: 'Bitcoin', decimals: 8 },
    { id: '2', symbol: 'USDT', name: 'Tether', decimals: 6 },
    { id: '3', symbol: 'ETH', name: 'Ethereum', decimals: 18 },
]

const activeMarket: Market = {
    id: '10',
    base_asset_id: '1',
    quote_asset_id: '2',
    tick_size: '0.01',
    quantity_step: '0.001',
    min_quantity: '0.001',
    status: 'ACTIVE',
}

const inactiveMarket: Market = {
    id: '20',
    base_asset_id: '3',
    quote_asset_id: '2',
    tick_size: '0.05',
    quantity_step: '0.02',
    min_quantity: '0.1',
    status: 'INACTIVE',
}

function stubMedia(desktop = true) {
    vi.stubGlobal('matchMedia', (query: string) => ({
        matches: desktop && query === '(min-width: 48rem)',
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
    }))
}

function renderList(disabled = false) {
    const onEdit = vi.fn()
    const onToggle = vi.fn()
    render(
        <MarketList
            markets={[activeMarket, inactiveMarket]}
            assets={assets}
            disabled={disabled}
            onEdit={onEdit}
            onToggle={onToggle}
        />,
    )

    return { onEdit, onToggle }
}

beforeEach(() => {
    stubMedia(true)
})

afterEach(() => {
    cleanup()
    vi.unstubAllGlobals()
})

describe('marketLabel', () => {
    it('builds a pair without spaces from base and quote symbols', () => {
        expect(marketLabel(activeMarket, assets)).toBe('BTC/USDT')
        expect(marketLabel(inactiveMarket, assets)).toBe('ETH/USDT')
    })

    it('falls back to asset ids when an asset is missing', () => {
        expect(marketLabel(activeMarket, assets.slice(0, 1))).toBe('BTC/2')
    })
})

describe('MarketList', () => {
    it('shows a table with exact parameters, status and actions on wide screens', () => {
        renderList()

        const table = screen.getByRole('table', { name: 'Справочник рынков' })

        expect(within(table).getByText('BTC/USDT')).toBeDefined()
        expect(within(table).getByText('ETH/USDT')).toBeDefined()
        expect(within(table).getByText('0.01')).toBeDefined()
        expect(within(table).getAllByText('0.001')).toHaveLength(2)
        expect(within(table).getByText('0.05')).toBeDefined()
        expect(within(table).getByText('0.02')).toBeDefined()
        expect(within(table).getByText('0.1')).toBeDefined()
        expect(within(table).getByText('Активен')).toBeDefined()
        expect(within(table).getByText('Неактивен')).toBeDefined()
        expect(within(table).queryByRole('button', { name: 'Изменить BTC/USDT' })).toBeNull()
        expect(within(table).getByRole('button', { name: 'Изменить ETH/USDT' })).toBeDefined()
        expect(within(table).getByRole('button', { name: 'Деактивировать BTC/USDT' })).toBeDefined()
        expect(within(table).getByRole('button', { name: 'Активировать ETH/USDT' })).toBeDefined()
    })

    it('calls edit and toggle handlers with the selected market', async () => {
        const user = userEvent.setup()
        const { onEdit, onToggle } = renderList()

        await user.click(screen.getByRole('button', { name: 'Изменить ETH/USDT' }))
        await user.click(screen.getByRole('button', { name: 'Деактивировать BTC/USDT' }))
        await user.click(screen.getByRole('button', { name: 'Активировать ETH/USDT' }))

        expect(onEdit).toHaveBeenCalledOnce()
        expect(onEdit).toHaveBeenCalledWith(inactiveMarket)
        expect(onToggle).toHaveBeenCalledTimes(2)
        expect(onToggle).toHaveBeenNthCalledWith(1, activeMarket)
        expect(onToggle).toHaveBeenNthCalledWith(2, inactiveMarket)
    })

    it('shows cards instead of a table on narrow screens', () => {
        stubMedia(false)
        renderList()

        const list = screen.getByRole('list', { name: 'Справочник рынков' })

        expect(screen.queryByRole('table')).toBeNull()
        expect(within(list).getByText('BTC/USDT')).toBeDefined()
        expect(within(list).getByText('ETH/USDT')).toBeDefined()
        expect(within(list).getByText('0.05')).toBeDefined()
        expect(within(list).getByText('0.1')).toBeDefined()
        expect(within(list).getByText('Активен')).toBeDefined()
        expect(within(list).getByText('Неактивен')).toBeDefined()
        expect(within(list).queryByRole('button', { name: 'Изменить BTC/USDT' })).toBeNull()
        expect(within(list).getByRole('button', { name: 'Изменить ETH/USDT' })).toBeDefined()
        expect(within(list).getByRole('button', { name: 'Деактивировать BTC/USDT' })).toBeDefined()
        expect(within(list).getByRole('button', { name: 'Активировать ETH/USDT' })).toBeDefined()
    })

    it('disables all actions when disabled is true', () => {
        renderList(true)

        const buttons = screen.getAllByRole('button')

        expect(buttons).toHaveLength(3)
        for (const button of buttons) {
            expect(button.hasAttribute('disabled')).toBe(true)
        }
    })
})

describe('DeactivateMarketDialog', () => {
    const onCancel = vi.fn()
    const onConfirm = vi.fn()

    function renderDialog({
        pending = false,
        error = null,
    }: { pending?: boolean; error?: string | null } = {}) {
        render(
            <DeactivateMarketDialog
                label="BTC/USDT"
                pending={pending}
                error={error}
                onConfirm={onConfirm}
                onCancel={onCancel}
            />,
        )
    }

    beforeEach(() => {
        onCancel.mockReset()
        onConfirm.mockReset()
    })

    afterEach(() => {
        cleanup()
    })

    it('opens an accessible alertdialog with the warning and focuses cancel', async () => {
        renderDialog()

        const dialog = screen.getByRole('alertdialog', { name: /BTC\/USDT/ })

        expect(within(dialog).getByText(/Все открытые заявки/)).toBeDefined()
        expect(within(dialog).getByText(/резервы освобождены/)).toBeDefined()
        expect(within(dialog).getByText(/восстановить отменённые заявки невозможно/)).toBeDefined()
        expect(within(dialog).getByRole('button', { name: 'Отмена' })).toBeDefined()
        expect(within(dialog).getByRole('button', { name: 'Деактивировать рынок' })).toBeDefined()

        const cancel = within(dialog).getByRole('button', { name: 'Отмена' })
        await waitFor(() => {
            expect(document.activeElement).toBe(cancel)
        })
    })

    it('calls onCancel without onConfirm when cancel is pressed', async () => {
        const user = userEvent.setup()
        renderDialog()

        await user.click(screen.getByRole('button', { name: 'Отмена' }))

        expect(onCancel).toHaveBeenCalledOnce()
        expect(onConfirm).not.toHaveBeenCalled()
    })

    it('calls onConfirm without onCancel when deactivation is confirmed', async () => {
        const user = userEvent.setup()
        renderDialog()

        await user.click(screen.getByRole('button', { name: 'Деактивировать рынок' }))

        expect(onConfirm).toHaveBeenCalledOnce()
        expect(onCancel).not.toHaveBeenCalled()
    })

    it('protects against repeated actions while pending', async () => {
        renderDialog({ pending: true })

        const dialog = screen.getByRole('alertdialog', { name: /BTC\/USDT/ })
        const cancel = within(dialog).getByRole('button', { name: 'Отмена' })
        const confirm = within(dialog).getByRole('button', { name: 'Деактивировать рынок' })

        expect(cancel.hasAttribute('disabled')).toBe(true)
        expect(confirm.hasAttribute('disabled')).toBe(true)

        fireEvent.click(cancel)
        fireEvent.click(confirm)
        fireEvent.keyDown(dialog, { key: 'Escape' })

        expect(onCancel).not.toHaveBeenCalled()
        expect(onConfirm).not.toHaveBeenCalled()
    })

    it('shows the error message', () => {
        renderDialog({ error: 'Не удалось деактивировать рынок' })

        const dialog = screen.getByRole('alertdialog', { name: /BTC\/USDT/ })

        expect(within(dialog).getByRole('alert').textContent).toBe(
            'Не удалось деактивировать рынок',
        )
    })
})
