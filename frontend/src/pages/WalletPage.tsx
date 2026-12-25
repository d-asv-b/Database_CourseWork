import { useEffect, useRef, useState } from 'react'
import { WalletBalances } from '@/features/accounts/components/WalletBalances'
import { useRetry } from '@/shared/hooks/useRetry'
import { useAccounts } from '@/features/accounts/hooks/queries'
import { TransferPanel } from '@/features/transfers/components/TransferPanel'
import { useTransfer } from '@/features/transfers/hooks/useTransfer'
import type { TransferMode } from '@/features/transfers/types'
import { Button } from '@/shared/ui/button'

interface TransferPanelState {
    mode: TransferMode
    assetId: string
    nonce: number
    triggerKey: string
}

const TRANSFER_PANEL_ID = 'wallet-transfer-panel'

export function WalletPage() {
    const accounts = useAccounts()
    const transfer = useTransfer()
    const [panel, setPanel] = useState<TransferPanelState | null>(null)
    const accountsRetry = useRetry(accounts.refetch)
    const nonce = useRef(0)
    const returnFocus = useRef<HTMLElement | null>(null)
    const data = accounts.data
    const hasAccounts = Boolean(data && data.length > 0)
    const noAccountsLoaded = Boolean(data && data.length === 0)
    const retryingAccounts = accountsRetry.retrying
    const busyAccounts = accounts.isFetching || retryingAccounts
    const missingData = (accounts.isError && !data) || retryingAccounts
    const stale = accounts.isError && Boolean(data)
    const locked = transfer.status === 'pending' || transfer.status === 'unknown'

    useEffect(() => {
        if (panel !== null || !returnFocus.current) {
            return
        }

        const trigger = returnFocus.current
        returnFocus.current = null
        if (trigger.isConnected) {
            trigger.focus()
        }
    }, [panel])

    function openPanel(
        mode: TransferMode,
        assetId: string,
        triggerKey: string,
        trigger: HTMLElement,
    ) {
        if (locked) {
            return
        }

        transfer.clear()
        nonce.current += 1
        returnFocus.current = trigger
        setPanel({ mode, assetId, nonce: nonce.current, triggerKey })
    }

    function closePanel() {
        if (locked) {
            return
        }

        transfer.clear()
        setPanel(null)
    }

    return (
        <section className="mx-auto max-w-5xl space-y-4">
            <title>Кошелёк · Биржа</title>
            <div className="flex flex-wrap items-center justify-between gap-3">
                <h1>Кошелёк</h1>
                <div className="flex flex-wrap gap-2">
                    <Button
                        disabled={locked}
                        aria-expanded={panel?.triggerKey === 'header:DEPOSIT'}
                        aria-controls={
                            panel?.triggerKey === 'header:DEPOSIT' ? TRANSFER_PANEL_ID : undefined
                        }
                        onClick={(event) =>
                            openPanel('DEPOSIT', '', 'header:DEPOSIT', event.currentTarget)
                        }
                    >
                        Пополнить
                    </Button>
                    <Button
                        variant="outline"
                        disabled={!hasAccounts || locked}
                        title={noAccountsLoaded ? 'Нет счетов для вывода' : undefined}
                        aria-expanded={panel?.triggerKey === 'header:WITHDRAW'}
                        aria-controls={
                            panel?.triggerKey === 'header:WITHDRAW' ? TRANSFER_PANEL_ID : undefined
                        }
                        onClick={(event) =>
                            openPanel('WITHDRAW', '', 'header:WITHDRAW', event.currentTarget)
                        }
                    >
                        Вывести
                    </Button>
                </div>
            </div>
            {panel && (
                <TransferPanel
                    key={`${panel.mode}:${panel.assetId}:${panel.nonce}`}
                    id={TRANSFER_PANEL_ID}
                    mode={panel.mode}
                    accounts={data ?? []}
                    initialAssetId={panel.assetId}
                    transfer={transfer}
                    onClose={closePanel}
                />
            )}
            {accounts.isPending && (
                <p role="status" className="text-sm text-muted-foreground">
                    Загрузка балансов…
                </p>
            )}
            {missingData && (
                <div
                    role="alert"
                    className="flex flex-wrap items-center gap-2 text-sm text-warning"
                >
                    Не удалось загрузить балансы
                    <Button
                        size="sm"
                        variant="outline"
                        disabled={busyAccounts}
                        onClick={() => void accountsRetry.retry()}
                    >
                        {busyAccounts ? 'Загрузка…' : 'Повторить'}
                    </Button>
                </div>
            )}
            {stale && (
                <p role="alert" className="text-sm text-warning">
                    Не удалось обновить балансы. Показаны последние известные данные.
                </p>
            )}
            {data && data.length === 0 && (
                <div className="space-y-2 rounded-md border bg-card p-4">
                    <p>В кошельке пока нет активов</p>
                    <p className="text-sm text-muted-foreground">
                        Пополните счёт, чтобы начать торговать.
                    </p>
                    <Button
                        variant="outline"
                        disabled={locked}
                        aria-expanded={panel?.triggerKey === 'empty:DEPOSIT'}
                        aria-controls={
                            panel?.triggerKey === 'empty:DEPOSIT' ? TRANSFER_PANEL_ID : undefined
                        }
                        onClick={(event) =>
                            openPanel('DEPOSIT', '', 'empty:DEPOSIT', event.currentTarget)
                        }
                    >
                        Пополнить кошелёк
                    </Button>
                </div>
            )}
            {data && data.length > 0 && (
                <WalletBalances
                    accounts={data}
                    expandedTrigger={panel?.triggerKey ?? null}
                    panelId={TRANSFER_PANEL_ID}
                    disabled={locked}
                    onTransfer={openPanel}
                />
            )}
        </section>
    )
}
