// @vitest-environment jsdom
import { cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { WalletBalances } from './components/WalletBalances'
import { makeAccount, stubMedia } from './testHelpers'

beforeEach(() => {
    stubMedia(true)
})

afterEach(() => {
    cleanup()
    vi.unstubAllGlobals()
})

describe('WalletBalances', () => {
    it('renders exact large fractional and fully reserved balances for multiple assets', () => {
        const large = '12345678901234567890.12345678901234567891'
        const accounts = [
            makeAccount({ balance: large, available: large }),
            makeAccount({
                id: '2',
                asset_id: '2',
                symbol: 'USDT',
                balance: '1000.50',
                reserved: '1000.50',
                available: '0',
            }),
            makeAccount({
                id: '3',
                asset_id: '3',
                symbol: 'ETH',
                balance: '0.00000000000000000001',
                reserved: '0.000000000000000000005',
                available: '0.000000000000000000005',
            }),
        ]
        render(
            <WalletBalances
                accounts={accounts}
                expandedTrigger={null}
                panelId="wallet-transfer-panel"
                onTransfer={vi.fn()}
            />,
        )

        const btc = screen.getByText('BTC').closest('tr') as HTMLTableRowElement
        expect(within(btc).getAllByText(large)).toHaveLength(2)
        expect(within(btc).getByRole('button', { name: 'Пополнить BTC' })).toBeDefined()
        expect(within(btc).getByRole('button', { name: 'Вывести BTC' })).toBeDefined()

        const largeCells = within(btc).getAllByText(large)
        for (const cell of largeCells) {
            expect(cell.classList.contains('whitespace-nowrap')).toBe(true)
            expect(cell.classList.contains('wrap-anywhere')).toBe(false)
        }

        const actions = within(btc).getByRole('button', { name: 'Пополнить BTC' })
            .parentElement as HTMLElement
        expect(actions.classList.contains('flex-nowrap')).toBe(true)

        const usdt = screen.getByText('USDT').closest('tr') as HTMLTableRowElement
        expect(within(usdt).getAllByText('1000.5')).toHaveLength(2)
        expect(within(usdt).getByText('0')).toBeDefined()

        const eth = screen.getByText('ETH').closest('tr') as HTMLTableRowElement
        expect(within(eth).getByText('0.00000000000000000001')).toBeDefined()
        expect(within(eth).getAllByText('0.000000000000000000005')).toHaveLength(2)

        expect(screen.getByRole('columnheader', { name: 'В резерве' })).toBeDefined()
        expect(screen.getByRole('columnheader', { name: 'Доступно' })).toBeDefined()
    })

    it('renders account cards on narrow screens', () => {
        stubMedia(false)
        const large = '12345678901234567890.12345678901234567891'
        render(
            <WalletBalances
                accounts={[makeAccount({ balance: large, reserved: '1', available: '9' })]}
                expandedTrigger={null}
                panelId="wallet-transfer-panel"
                onTransfer={vi.fn()}
            />,
        )

        const list = screen.getByRole('list', { name: 'Балансы активов' })
        expect(screen.queryByRole('table')).toBeNull()
        expect(screen.getByText(large)).toBeDefined()
        expect(screen.getByText('1')).toBeDefined()
        expect(screen.getByText('9')).toBeDefined()
        expect(screen.getByText(large).classList.contains('wrap-anywhere')).toBe(true)
        expect(within(list).getByRole('button', { name: 'Пополнить BTC' })).toBeDefined()
        expect(within(list).getByRole('button', { name: 'Вывести BTC' })).toBeDefined()
    })

    it('passes the clicked row action and disables actions while an operation is locked', async () => {
        const onTransfer = vi.fn()
        const account = makeAccount()
        const view = render(
            <WalletBalances
                accounts={[account]}
                expandedTrigger="row:DEPOSIT:1"
                panelId="wallet-transfer-panel"
                onTransfer={onTransfer}
                disabled
            />,
        )
        const user = userEvent.setup()
        const deposit = screen.getByRole('button', { name: 'Пополнить BTC' })
        expect(deposit.hasAttribute('disabled')).toBe(true)
        expect(deposit.getAttribute('aria-expanded')).toBe('true')
        expect(deposit.getAttribute('aria-controls')).toBe('wallet-transfer-panel')
        await user.click(deposit)
        expect(onTransfer).not.toHaveBeenCalled()

        view.rerender(
            <WalletBalances
                accounts={[account]}
                expandedTrigger={null}
                panelId="wallet-transfer-panel"
                onTransfer={onTransfer}
            />,
        )
        const withdraw = screen.getByRole('button', { name: 'Вывести BTC' })
        expect(withdraw.hasAttribute('disabled')).toBe(false)
        await user.click(withdraw)
        expect(onTransfer).toHaveBeenCalledWith('WITHDRAW', '1', 'row:WITHDRAW:1', withdraw)
    })
})
