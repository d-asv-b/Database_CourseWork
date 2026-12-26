import { Fragment, useState } from 'react'
import { Button } from '@/shared/ui/button'
import { Badge } from '@/shared/ui/badge'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/shared/ui/table'
import { useMediaQuery } from '@/shared/hooks/useMediaQuery'
import type { Account } from '@/features/accounts/types'
import { useTransferHistory } from '../hooks/queries'
import type { Transfer } from '../types'
import {
    formatTransferTime,
    transferAmountText,
    transferAssetLabel,
    transferDirectionLabel,
    transferStatusLabel,
} from '../historyDisplay'
import { TransferDetails } from './TransferDetails'

export interface TransferHistoryProps {
    accounts: readonly Account[]
}

function detailsId(id: string) {
    return `transfer-details-${id}`
}

function StatusBadge({ status }: { status: Transfer['status'] }) {
    return (
        <Badge variant={status === 'COMPLETED' ? 'outline' : 'destructive'}>
            {transferStatusLabel(status)}
        </Badge>
    )
}

function Amount({ transfer, wrap = false }: { transfer: Transfer; wrap?: boolean }) {
    const rejected = transfer.status === 'REJECTED'
    const completedDeposit = transfer.status === 'COMPLETED' && transfer.direction === 'DEPOSIT'
    const tone = rejected ? 'text-muted-foreground' : completedDeposit ? 'text-success' : ''

    return (
        <span className={`font-mono ${wrap ? 'wrap-anywhere' : 'whitespace-nowrap'} ${tone}`}>
            {transferAmountText(transfer)}
        </span>
    )
}

function HistoryTable({
    items,
    accounts,
    expanded,
    onToggle,
}: {
    items: readonly Transfer[]
    accounts: readonly Account[]
    expanded: ReadonlySet<string>
    onToggle: (id: string) => void
}) {
    return (
        <Table aria-label="История переводов" className="text-sm">
            <TableHeader>
                <TableRow className="hover:bg-transparent">
                    <TableHead>Дата</TableHead>
                    <TableHead>Направление</TableHead>
                    <TableHead>Актив</TableHead>
                    <TableHead className="text-right">Сумма</TableHead>
                    <TableHead>Статус</TableHead>
                    <TableHead className="text-right">
                        <span className="sr-only">Действия</span>
                    </TableHead>
                </TableRow>
            </TableHeader>
            <TableBody>
                {items.map((transfer) => {
                    const symbol = transferAssetLabel(transfer, accounts)
                    const open = expanded.has(transfer.id)
                    const detailId = detailsId(transfer.id)

                    return (
                        <Fragment key={transfer.id}>
                            <TableRow>
                                <TableCell>
                                    <time dateTime={transfer.created_at}>
                                        {formatTransferTime(transfer.created_at)}
                                    </time>
                                </TableCell>
                                <TableCell>{transferDirectionLabel(transfer.direction)}</TableCell>
                                <TableCell className="font-medium">{symbol}</TableCell>
                                <TableCell className="text-right">
                                    <Amount transfer={transfer} />
                                </TableCell>
                                <TableCell>
                                    <StatusBadge status={transfer.status} />
                                </TableCell>
                                <TableCell className="text-right">
                                    <Button
                                        type="button"
                                        size="sm"
                                        variant="outline"
                                        aria-label={`Подробности перевода ${transfer.id}`}
                                        aria-expanded={open}
                                        aria-controls={open ? detailId : undefined}
                                        onClick={() => onToggle(transfer.id)}
                                    >
                                        Подробности
                                    </Button>
                                </TableCell>
                            </TableRow>
                            {open && (
                                <TableRow className="hover:bg-transparent">
                                    <TableCell colSpan={6} className="p-2 whitespace-normal">
                                        <TransferDetails
                                            id={detailId}
                                            transfer={transfer}
                                            symbol={symbol}
                                        />
                                    </TableCell>
                                </TableRow>
                            )}
                        </Fragment>
                    )
                })}
            </TableBody>
        </Table>
    )
}

function HistoryCards({
    items,
    accounts,
    expanded,
    onToggle,
}: {
    items: readonly Transfer[]
    accounts: readonly Account[]
    expanded: ReadonlySet<string>
    onToggle: (id: string) => void
}) {
    return (
        <ul aria-label="История переводов" className="space-y-3">
            {items.map((transfer) => {
                const symbol = transferAssetLabel(transfer, accounts)
                const open = expanded.has(transfer.id)
                const detailId = detailsId(transfer.id)

                return (
                    <li
                        key={transfer.id}
                        className="min-w-0 space-y-2 rounded-md border bg-card p-3"
                    >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                            <time
                                dateTime={transfer.created_at}
                                className="text-sm text-muted-foreground"
                            >
                                {formatTransferTime(transfer.created_at)}
                            </time>
                            <StatusBadge status={transfer.status} />
                        </div>
                        <dl className="space-y-1 text-sm">
                            <div className="flex justify-between gap-2">
                                <dt className="shrink-0 text-muted-foreground">Направление</dt>
                                <dd className="text-right">
                                    {transferDirectionLabel(transfer.direction)}
                                </dd>
                            </div>
                            <div className="flex justify-between gap-2">
                                <dt className="shrink-0 text-muted-foreground">Актив</dt>
                                <dd className="text-right font-medium">{symbol}</dd>
                            </div>
                            <div className="flex justify-between gap-2">
                                <dt className="shrink-0 text-muted-foreground">Сумма</dt>
                                <dd className="min-w-0 text-right">
                                    <Amount transfer={transfer} wrap />
                                </dd>
                            </div>
                        </dl>
                        <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            aria-label={`Подробности перевода ${transfer.id}`}
                            aria-expanded={open}
                            aria-controls={open ? detailId : undefined}
                            onClick={() => onToggle(transfer.id)}
                        >
                            Подробности
                        </Button>
                        {open && (
                            <TransferDetails id={detailId} transfer={transfer} symbol={symbol} />
                        )}
                    </li>
                )
            })}
        </ul>
    )
}

export function TransferHistory({ accounts }: TransferHistoryProps) {
    const desktop = useMediaQuery('(min-width: 48rem)')
    const query = useTransferHistory()
    const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set())
    const items = query.items
    const hasItems = items.length > 0
    const initialError = query.isError && !hasItems
    const stale = query.isError && hasItems && !query.isFetchNextPageError
    const nextPageError = query.isError && hasItems && query.isFetchNextPageError
    const busy = query.isFetching

    function toggle(id: string) {
        setExpanded((current) => {
            const next = new Set(current)

            if (next.has(id)) {
                next.delete(id)
            } else {
                next.add(id)
            }

            return next
        })
    }

    return (
        <section aria-label="История переводов" aria-busy={busy} className="min-w-0 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
                <h2>История переводов</h2>
                <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={busy}
                    onClick={() => void query.refetch()}
                >
                    Обновить
                </Button>
            </div>
            {query.isPending && (
                <p role="status" className="text-sm text-muted-foreground">
                    Загрузка истории переводов…
                </p>
            )}
            {initialError && (
                <div
                    role="alert"
                    className="flex flex-wrap items-center gap-2 text-sm text-warning"
                >
                    Не удалось загрузить историю переводов
                    <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={busy}
                        onClick={() => void query.refetch()}
                    >
                        Повторить загрузку
                    </Button>
                </div>
            )}
            {stale && (
                <p role="alert" className="text-sm text-warning">
                    Не удалось обновить историю переводов. Показаны последние известные данные.
                </p>
            )}
            {!hasItems && !query.isPending && !initialError && (
                <p role="status" className="text-sm text-muted-foreground">
                    История переводов пуста
                </p>
            )}
            {hasItems &&
                (desktop ? (
                    <HistoryTable
                        items={items}
                        accounts={accounts}
                        expanded={expanded}
                        onToggle={toggle}
                    />
                ) : (
                    <HistoryCards
                        items={items}
                        accounts={accounts}
                        expanded={expanded}
                        onToggle={toggle}
                    />
                ))}
            {nextPageError && (
                <div
                    role="alert"
                    className="flex flex-wrap items-center gap-2 text-sm text-warning"
                >
                    Не удалось загрузить следующую страницу переводов
                    <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={query.isFetchingNextPage}
                        onClick={() => void query.fetchNextPage()}
                    >
                        Повторить загрузку
                    </Button>
                </div>
            )}
            {query.isFetchingNextPage && (
                <p role="status" className="text-sm text-muted-foreground">
                    Загрузка следующей страницы…
                </p>
            )}
            {query.hasNextPage && !nextPageError && (
                <div className="flex justify-center">
                    <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={query.isFetchingNextPage}
                        onClick={() => void query.fetchNextPage()}
                    >
                        Загрузить ещё
                    </Button>
                </div>
            )}
        </section>
    )
}
