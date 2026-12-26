import { formatDecimal } from '@/shared/utils/decimal'
import type { Account } from '@/features/accounts/types'
import type { Transfer } from './types'

const directions: Record<Transfer['direction'], string> = {
    DEPOSIT: 'Пополнение',
    WITHDRAW: 'Снятие',
}

const statuses: Record<Transfer['status'], string> = {
    COMPLETED: 'Выполнено',
    REJECTED: 'Отклонено',
}

const transferTime = new Intl.DateTimeFormat('ru-RU', {
    timeZone: 'UTC',
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
})

export function transferDirectionLabel(direction: Transfer['direction']) {
    return directions[direction]
}

export function transferStatusLabel(status: Transfer['status']) {
    return statuses[status]
}

export function transferAssetLabel(transfer: Transfer, accounts: readonly Account[]) {
    return (
        accounts.find((account) => account.asset_id === transfer.asset_id)?.symbol ??
        transfer.asset_id
    )
}

// Знак показывает движение средств только у проведённого перевода.
export function transferAmountText(transfer: Transfer) {
    const amount = formatDecimal(transfer.amount)

    if (transfer.status !== 'COMPLETED') {
        return amount
    }

    return transfer.direction === 'DEPOSIT' ? `+${amount}` : `−${amount}`
}

export function formatTransferTime(value: string | null | undefined) {
    if (!value) {
        return '—'
    }

    const date = new Date(value)

    return Number.isNaN(date.getTime()) ? '—' : transferTime.format(date)
}
