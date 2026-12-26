// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { MarketForm, MARKET_FORM_ID, type MarketFormProps } from './MarketForm'
import type { Asset, Market, NewMarket } from './types'

const assets: Asset[] = [
    { id: '1', symbol: 'BTC', name: 'Bitcoin', decimals: 8 },
    { id: '2', symbol: 'USDT', name: 'Tether', decimals: 6 },
    { id: '3', symbol: 'ETH', name: 'Ethereum', decimals: 18 },
]

const market: Market = {
    id: '10',
    base_asset_id: '1',
    quote_asset_id: '2',
    tick_size: '0.01',
    quantity_step: '0.001',
    min_quantity: '0.01',
    status: 'ACTIVE',
}

const created: NewMarket = {
    base_asset_id: '1',
    quote_asset_id: '2',
    tick_size: '0.01',
    quantity_step: '0.001',
    min_quantity: '0.01',
}

interface RenderOptions {
    assets?: readonly Asset[]
    market?: Market | null
    pending?: boolean
    error?: string | null
}

function renderForm(options: RenderOptions = {}) {
    const props: MarketFormProps = {
        assets: options.assets ?? assets,
        market: options.market ?? null,
        pending: options.pending ?? false,
        error: options.error ?? null,
        onSubmit: vi.fn(async () => {}),
        onCancel: vi.fn(),
    }
    const view = render(<MarketForm {...props} />)

    return { ...view, props }
}

function optionLabels(select: HTMLElement) {
    return Array.from((select as HTMLSelectElement).options).map((option) => option.text)
}

async function fillCreated(user: ReturnType<typeof userEvent.setup>) {
    await user.selectOptions(screen.getByLabelText('Базовый актив'), '1')
    await user.selectOptions(screen.getByLabelText('Котируемый актив'), '2')
    await user.type(screen.getByLabelText('Шаг цены'), '0.01')
    await user.type(screen.getByLabelText('Шаг количества'), '0.001')
    await user.type(screen.getByLabelText('Минимальное количество'), '0.01')
}

afterEach(() => {
    cleanup()
})

describe('MarketForm', () => {
    it('creates a market with native symbol selects and focuses the base asset', async () => {
        const user = userEvent.setup()
        const { props } = renderForm()

        expect(screen.getByRole('form', { name: 'Новый рынок' }).getAttribute('id')).toBe(
            MARKET_FORM_ID,
        )
        const base = screen.getByLabelText('Базовый актив') as HTMLSelectElement
        const quote = screen.getByLabelText('Котируемый актив') as HTMLSelectElement
        const tickSize = screen.getByLabelText('Шаг цены') as HTMLInputElement
        const quantityStep = screen.getByLabelText('Шаг количества') as HTMLInputElement
        const minQuantity = screen.getByLabelText('Минимальное количество') as HTMLInputElement
        expect(base.tagName).toBe('SELECT')
        expect(quote.tagName).toBe('SELECT')
        expect(optionLabels(base)).toEqual(['Выберите актив', 'BTC', 'USDT', 'ETH'])
        expect(optionLabels(quote)).toEqual(['Выберите актив', 'BTC', 'USDT', 'ETH'])
        expect(base.hasAttribute('disabled')).toBe(false)
        await waitFor(() => {
            expect(document.activeElement).toBe(base)
        })
        expect(tickSize.value).toBe('')
        expect(quantityStep.value).toBe('')
        expect(minQuantity.value).toBe('')
        expect(screen.getByRole('button', { name: 'Сохранить' })).toBeDefined()
        expect(screen.getByRole('button', { name: 'Отмена' })).toBeDefined()

        await fillCreated(user)
        await user.click(screen.getByRole('button', { name: 'Сохранить' }))

        await waitFor(() => {
            expect(props.onSubmit).toHaveBeenCalledWith(created)
        })
        expect(props.onSubmit).toHaveBeenCalledTimes(1)
        expect(props.onCancel).not.toHaveBeenCalled()
    })

    it('edits only parameters and keeps the market pair immutable', async () => {
        const user = userEvent.setup()
        const { props } = renderForm({ market })

        const base = screen.getByLabelText('Базовый актив') as HTMLSelectElement
        const quote = screen.getByLabelText('Котируемый актив') as HTMLSelectElement
        const tickSize = screen.getByLabelText('Шаг цены') as HTMLInputElement
        expect(screen.getByRole('form', { name: 'Изменение рынка BTC/USDT' })).toBeDefined()
        expect(base.value).toBe('1')
        expect(quote.value).toBe('2')
        expect(base.disabled).toBe(true)
        expect(quote.disabled).toBe(true)
        expect(optionLabels(base)).toEqual(['BTC'])
        expect(optionLabels(quote)).toEqual(['USDT'])
        expect(tickSize.value).toBe('0.01')
        expect((screen.getByLabelText('Шаг количества') as HTMLInputElement).value).toBe('0.001')
        expect((screen.getByLabelText('Минимальное количество') as HTMLInputElement).value).toBe(
            '0.01',
        )
        await waitFor(() => {
            expect(document.activeElement).toBe(tickSize)
        })

        // Подменяем пару в DOM: форма всё равно обязана отправить пару из market.
        const forged = document.createElement('option')
        forged.value = '3'
        forged.textContent = 'ETH'
        base.append(forged)
        base.value = '3'
        fireEvent.change(base)
        await user.clear(tickSize)
        await user.type(tickSize, '0.05')
        await user.click(screen.getByRole('button', { name: 'Сохранить' }))

        await waitFor(() => {
            expect(props.onSubmit).toHaveBeenCalledWith({ ...created, tick_size: '0.05' })
        })
        expect(props.onSubmit).toHaveBeenCalledTimes(1)
    })

    it('blocks all controls and actions while saving', async () => {
        const user = userEvent.setup()
        const { props } = renderForm({ market, pending: true })

        expect(screen.getByLabelText('Базовый актив').hasAttribute('disabled')).toBe(true)
        expect(screen.getByLabelText('Котируемый актив').hasAttribute('disabled')).toBe(true)
        expect(screen.getByLabelText('Шаг цены').hasAttribute('disabled')).toBe(true)
        expect(screen.getByLabelText('Шаг количества').hasAttribute('disabled')).toBe(true)
        expect(screen.getByLabelText('Минимальное количество').hasAttribute('disabled')).toBe(true)
        const save = screen.getByRole('button', { name: 'Сохранить' })
        const cancel = screen.getByRole('button', { name: 'Отмена' })
        expect(save.hasAttribute('disabled')).toBe(true)
        expect(save.getAttribute('aria-busy')).toBe('true')
        expect(cancel.hasAttribute('disabled')).toBe(true)
        expect(screen.getByRole('status').textContent).toBe('Сохранение…')

        await user.click(save)
        await user.click(cancel)
        fireEvent.submit(screen.getByRole('form'))
        await Promise.resolve()

        expect(props.onSubmit).not.toHaveBeenCalled()
        expect(props.onCancel).not.toHaveBeenCalled()
    })

    it('shows the submit error and keeps the form available', () => {
        renderForm({ market, error: 'Не удалось сохранить рынок' })

        const alert = screen.getByRole('alert')

        expect(alert.textContent).toBe('Не удалось сохранить рынок')
        expect(screen.getByRole('button', { name: 'Сохранить' }).hasAttribute('disabled')).toBe(
            false,
        )
    })

    it('validates required fields and rejects the same asset on both sides', async () => {
        const user = userEvent.setup()
        const { props } = renderForm()

        await user.click(screen.getByRole('button', { name: 'Сохранить' }))

        expect(props.onSubmit).not.toHaveBeenCalled()
        expect(screen.getByLabelText('Базовый актив').getAttribute('aria-invalid')).toBe('true')
        expect(screen.getByLabelText('Котируемый актив').getAttribute('aria-invalid')).toBe('true')
        expect(screen.getByLabelText('Шаг цены').getAttribute('aria-invalid')).toBe('true')
        expect(screen.getByLabelText('Шаг количества').getAttribute('aria-invalid')).toBe('true')
        expect(screen.getByLabelText('Минимальное количество').getAttribute('aria-invalid')).toBe(
            'true',
        )
        expect(screen.getByLabelText('Шаг цены').getAttribute('aria-describedby')).toBeTruthy()

        await user.selectOptions(screen.getByLabelText('Базовый актив'), '1')
        await user.selectOptions(screen.getByLabelText('Котируемый актив'), '1')
        await user.type(screen.getByLabelText('Шаг цены'), '0.01')
        await user.type(screen.getByLabelText('Шаг количества'), '0.001')
        await user.type(screen.getByLabelText('Минимальное количество'), '0.01')
        await user.click(screen.getByRole('button', { name: 'Сохранить' }))

        await waitFor(() => {
            expect(screen.getByLabelText('Котируемый актив').getAttribute('aria-invalid')).toBe(
                'true',
            )
        })
        expect(props.onSubmit).not.toHaveBeenCalled()
    })

    it('uses the current asset catalog when options change', async () => {
        const user = userEvent.setup()
        const { rerender, props } = renderForm()
        const base = screen.getByLabelText('Базовый актив') as HTMLSelectElement
        const quote = screen.getByLabelText('Котируемый актив') as HTMLSelectElement
        expect(optionLabels(base)).toEqual(['Выберите актив', 'BTC', 'USDT', 'ETH'])

        const nextAssets: Asset[] = [
            ...assets,
            { id: '4', symbol: 'SOL', name: 'Solana', decimals: 9 },
        ]
        rerender(<MarketForm {...props} assets={nextAssets} />)
        expect(optionLabels(base)).toEqual(['Выберите актив', 'BTC', 'USDT', 'ETH', 'SOL'])
        expect(optionLabels(quote)).toEqual(['Выберите актив', 'BTC', 'USDT', 'ETH', 'SOL'])

        await user.selectOptions(screen.getByLabelText('Базовый актив'), '3')
        await user.selectOptions(screen.getByLabelText('Котируемый актив'), '2')
        await user.type(screen.getByLabelText('Шаг цены'), '0.01')
        await user.type(screen.getByLabelText('Шаг количества'), '0.001')
        await user.type(screen.getByLabelText('Минимальное количество'), '0.01')

        rerender(<MarketForm {...props} assets={assets.filter((asset) => asset.id !== '3')} />)
        await user.click(screen.getByRole('button', { name: 'Сохранить' }))

        await waitFor(() => {
            expect(screen.getByLabelText('Базовый актив').getAttribute('aria-invalid')).toBe('true')
        })
        expect(props.onSubmit).not.toHaveBeenCalled()
    })

    it('cancels editing through the cancel button', async () => {
        const user = userEvent.setup()
        const { props } = renderForm({ market })

        await user.click(screen.getByRole('button', { name: 'Отмена' }))

        expect(props.onCancel).toHaveBeenCalledTimes(1)
        expect(props.onSubmit).not.toHaveBeenCalled()
    })
})
