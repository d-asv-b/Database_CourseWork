import type { Account } from '@/features/accounts/types'
import { useAssets } from '@/features/market/hooks/queries'
import type { useTransfer } from '../hooks/useTransfer'
import type { TransferBody, TransferMode } from '../types'
import { TransferForm } from './TransferForm'

export type TransferController = ReturnType<typeof useTransfer> & {
    restored: Readonly<{ key: string; body: Readonly<TransferBody> }> | null
    storageError: string
    recheckStorage: () => void
}

interface TransferPanelProps {
    id: string
    mode: TransferMode
    accounts: Account[]
    initialAssetId: string
    transfer: TransferController
    onClose: () => void
}

export function TransferPanel(props: TransferPanelProps) {
    const assets = useAssets()
    const heading = props.mode === 'DEPOSIT' ? 'Пополнение' : 'Вывод'

    return <TransferForm {...props} assets={assets} heading={heading} />
}
