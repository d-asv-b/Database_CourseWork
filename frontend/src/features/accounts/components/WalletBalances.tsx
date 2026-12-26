import { Button } from '@/shared/ui/button'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/shared/ui/table'
import { useMediaQuery } from '@/shared/hooks/useMediaQuery'
import { formatDecimal } from '@/shared/utils/decimal'
import type { TransferMode } from '@/features/transfers/types'
import type { Account } from '../types'

export interface WalletBalancesProps {
    accounts: Account[]
    expandedTrigger: string | null
    panelId: string
    disabled?: boolean
    onTransfer: (
        mode: TransferMode,
        assetId: string,
        triggerKey: string,
        trigger: HTMLElement,
    ) => void
}

interface AccountActionsProps {
    account: Account
    expandedTrigger: string | null
    panelId: string
    disabled: boolean
    onTransfer: WalletBalancesProps['onTransfer']
}

function AccountActions({
    account,
    expandedTrigger,
    panelId,
    disabled,
    onTransfer,
}: AccountActionsProps) {
    const depositKey = `row:DEPOSIT:${account.asset_id}`
    const withdrawKey = `row:WITHDRAW:${account.asset_id}`

    if (account.blocked) {
        return <span className="text-sm text-destructive">Заблокирован</span>
    }

    return (
        <div className="flex flex-nowrap gap-1">
            <Button
                size="sm"
                variant="outline"
                disabled={disabled}
                aria-label={`Пополнить ${account.symbol}`}
                aria-expanded={expandedTrigger === depositKey}
                aria-controls={expandedTrigger === depositKey ? panelId : undefined}
                onClick={(event) =>
                    onTransfer('DEPOSIT', account.asset_id, depositKey, event.currentTarget)
                }
            >
                Пополнить
            </Button>
            <Button
                size="sm"
                variant="outline"
                disabled={disabled}
                aria-label={`Вывести ${account.symbol}`}
                aria-expanded={expandedTrigger === withdrawKey}
                aria-controls={expandedTrigger === withdrawKey ? panelId : undefined}
                onClick={(event) =>
                    onTransfer('WITHDRAW', account.asset_id, withdrawKey, event.currentTarget)
                }
            >
                Вывести
            </Button>
        </div>
    )
}

function BalanceRow({ label, value }: { label: string; value: string }) {
    return (
        <div className="flex justify-between gap-2">
            <dt className="shrink-0 text-muted-foreground">{label}</dt>
            <dd className="text-right font-mono wrap-anywhere">{formatDecimal(value)}</dd>
        </div>
    )
}

function BalancesTable({
    accounts,
    expandedTrigger,
    panelId,
    disabled = false,
    onTransfer,
}: WalletBalancesProps) {
    return (
        <Table aria-label="Балансы активов" className="text-sm">
            <TableHeader>
                <TableRow className="hover:bg-transparent">
                    <TableHead>Актив</TableHead>
                    <TableHead className="text-right">Баланс</TableHead>
                    <TableHead className="text-right">В резерве</TableHead>
                    <TableHead className="text-right">Доступно</TableHead>
                    <TableHead className="sticky right-0 z-10 bg-background pl-3 shadow-[-8px_0_8px_-8px_rgba(0,0,0,0.35)]">
                        <span className="sr-only">Действия</span>
                    </TableHead>
                </TableRow>
            </TableHeader>
            <TableBody>
                {accounts.map((account) => (
                    <TableRow key={account.id}>
                        <TableCell className="font-medium">{account.symbol}</TableCell>
                        <TableCell className="text-right font-mono whitespace-nowrap">
                            {formatDecimal(account.balance)}
                        </TableCell>
                        <TableCell className="text-right font-mono whitespace-nowrap">
                            {formatDecimal(account.reserved)}
                        </TableCell>
                        <TableCell className="text-right font-mono whitespace-nowrap">
                            {formatDecimal(account.available)}
                        </TableCell>
                        <TableCell className="sticky right-0 z-10 bg-background pl-3 shadow-[-8px_0_8px_-8px_rgba(0,0,0,0.35)]">
                            <AccountActions
                                account={account}
                                expandedTrigger={expandedTrigger}
                                panelId={panelId}
                                disabled={disabled}
                                onTransfer={onTransfer}
                            />
                        </TableCell>
                    </TableRow>
                ))}
            </TableBody>
        </Table>
    )
}

function BalanceCards({
    accounts,
    expandedTrigger,
    panelId,
    disabled = false,
    onTransfer,
}: WalletBalancesProps) {
    return (
        <ul aria-label="Балансы активов" className="space-y-3">
            {accounts.map((account) => (
                <li key={account.id} className="rounded-md border bg-card p-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                        <h2>{account.symbol}</h2>
                        <AccountActions
                            account={account}
                            expandedTrigger={expandedTrigger}
                            panelId={panelId}
                            disabled={disabled}
                            onTransfer={onTransfer}
                        />
                    </div>
                    <dl className="mt-2 space-y-1 text-sm">
                        <BalanceRow label="Баланс" value={account.balance} />
                        <BalanceRow label="В резерве" value={account.reserved} />
                        <BalanceRow label="Доступно" value={account.available} />
                    </dl>
                </li>
            ))}
        </ul>
    )
}

export function WalletBalances({
    accounts,
    expandedTrigger,
    panelId,
    disabled = false,
    onTransfer,
}: WalletBalancesProps) {
    const desktop = useMediaQuery('(min-width: 48rem)')

    if (desktop) {
        return (
            <BalancesTable
                accounts={accounts}
                expandedTrigger={expandedTrigger}
                panelId={panelId}
                disabled={disabled}
                onTransfer={onTransfer}
            />
        )
    }

    return (
        <BalanceCards
            accounts={accounts}
            expandedTrigger={expandedTrigger}
            panelId={panelId}
            disabled={disabled}
            onTransfer={onTransfer}
        />
    )
}
