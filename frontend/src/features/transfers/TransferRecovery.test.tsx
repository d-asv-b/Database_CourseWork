// @vitest-environment jsdom
import { cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
    TransferRecovery,
    TransferStorageError,
    type RestoredTransfer,
} from './components/TransferRecovery'

const restored: RestoredTransfer = {
    key: 'restored-key',
    body: { asset_id: '1', direction: 'DEPOSIT', amount: '10.5' },
}

afterEach(() => {
    cleanup()
})

describe('TransferRecovery', () => {
    it('shows the warning, operation details and key without editing or cancelling', async () => {
        const onRetry = vi.fn()
        render(
            <TransferRecovery
                restored={restored}
                status="unknown"
                message="Результат перевода неизвестен."
                symbol="BTC"
                storageError=""
                onRetry={onRetry}
            />,
        )

        const region = screen.getByRole('region', { name: 'Восстановление перевода' })
        expect(within(region).getByRole('alert').textContent).toContain('мог быть уже проведён')
        expect(within(region).getByText('Пополнение')).toBeDefined()
        expect(within(region).getByText('BTC')).toBeDefined()
        expect(within(region).getByText('10.5 BTC')).toBeDefined()
        expect(within(region).getByText('restored-key')).toBeDefined()
        expect(within(region).getByText('Результат перевода неизвестен.')).toBeDefined()
        expect(within(region).queryByRole('textbox')).toBeNull()
        expect(within(region).queryByRole('combobox')).toBeNull()
        expect(within(region).queryByRole('button', { name: /Закрыть|Отмена/ })).toBeNull()
        expect(onRetry).not.toHaveBeenCalled()
    })

    it('uses the asset id when the symbol is unknown', () => {
        render(
            <TransferRecovery
                restored={{
                    key: 'withdraw-key',
                    body: { asset_id: '77', direction: 'WITHDRAW', amount: '2' },
                }}
                status="unknown"
                message=""
                symbol={null}
                storageError=""
                onRetry={vi.fn()}
            />,
        )

        const region = screen.getByRole('region', { name: 'Восстановление перевода' })
        expect(within(region).getByText('Вывод')).toBeDefined()
        expect(within(region).getByText('77')).toBeDefined()
        expect(within(region).getByText('2 77')).toBeDefined()
    })

    it('retries manually and blocks the repeat while pending', async () => {
        const onRetry = vi.fn()
        const user = userEvent.setup()
        const view = render(
            <TransferRecovery
                restored={restored}
                status="unknown"
                message=""
                symbol="BTC"
                storageError=""
                onRetry={onRetry}
            />,
        )

        const retry = screen.getByRole('button', { name: 'Повторить ту же операцию' })
        await user.click(retry)
        expect(onRetry).toHaveBeenCalledTimes(1)
        expect(vi.mocked(onRetry).mock.calls).toHaveLength(1)

        view.rerender(
            <TransferRecovery
                restored={restored}
                status="pending"
                message=""
                symbol="BTC"
                storageError=""
                onRetry={onRetry}
            />,
        )

        expect(screen.getByRole('status').textContent).toContain('Отправка')
        expect(
            screen
                .getByRole('button', { name: 'Повторить ту же операцию' })
                .hasAttribute('disabled'),
        ).toBe(true)
    })

    it('blocks retry on any storage error and sets aria-busy only while pending', async () => {
        const onRetry = vi.fn()
        const user = userEvent.setup()
        const view = render(
            <TransferRecovery
                restored={restored}
                status="unknown"
                message=""
                symbol="BTC"
                storageError="Обнаружена другая сохранённая попытка перевода."
                onRetry={onRetry}
            />,
        )

        const retry = screen.getByRole('button', { name: 'Повторить ту же операцию' })
        expect(retry.hasAttribute('disabled')).toBe(true)
        await user.click(retry)
        expect(onRetry).not.toHaveBeenCalled()
        expect(
            screen
                .getByRole('region', { name: 'Восстановление перевода' })
                .getAttribute('aria-busy'),
        ).toBe('false')

        view.rerender(
            <TransferRecovery
                restored={restored}
                status="pending"
                message=""
                symbol="BTC"
                storageError=""
                onRetry={onRetry}
            />,
        )

        expect(
            screen
                .getByRole('region', { name: 'Восстановление перевода' })
                .getAttribute('aria-busy'),
        ).toBe('true')
        expect(retry.hasAttribute('disabled')).toBe(true)
    })

    it('shows a confirmed outcome without a retry action', () => {
        const view = render(
            <TransferRecovery
                restored={restored}
                status="success"
                message="Пополнение выполнено"
                symbol="BTC"
                storageError=""
                onRetry={vi.fn()}
            />,
        )

        expect(screen.getByText('Пополнение выполнено')).toBeDefined()
        expect(screen.queryByRole('button', { name: 'Повторить ту же операцию' })).toBeNull()

        view.rerender(
            <TransferRecovery
                restored={restored}
                status="error"
                message="Сервер отклонил перевод"
                symbol="BTC"
                storageError=""
                onRetry={vi.fn()}
            />,
        )

        expect(screen.getByText('Сервер отклонил перевод')).toBeDefined()
        expect(screen.queryByRole('button', { name: 'Повторить ту же операцию' })).toBeNull()
    })
})

describe('TransferStorageError', () => {
    it('shows the message and rechecks storage', async () => {
        const onRecheck = vi.fn()
        const user = userEvent.setup()
        render(
            <TransferStorageError
                message="Не удалось прочитать сохранённый перевод"
                onRecheck={onRecheck}
            />,
        )

        expect(screen.getByRole('alert').textContent).toContain(
            'Не удалось прочитать сохранённый перевод',
        )
        await user.click(screen.getByRole('button', { name: 'Проверить снова' }))
        expect(onRecheck).toHaveBeenCalledTimes(1)
    })
})
