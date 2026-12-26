import { useQuery, skipToken } from '@tanstack/react-query'
import { useAuth } from '@/features/auth/session/useAuth'
import { ApiError } from '@/shared/api/error'
import { Button } from '@/shared/ui/button'
import { Table, TableHeader, TableHead, TableRow, TableBody, TableCell } from '@/shared/ui/table'
import { loadReport, pageSize, type Filters, type Report } from './reports'

interface Props {
    report: Report
    filters: Filters
    offset: number
    onPage: (offset: number) => void
}

export function Results({ report, filters, offset, onPage }: Props) {
    const { request, user } = useAuth()
    const query = useQuery({
        queryKey: ['analytics', user?.id, report, filters, offset],
        queryFn: request
            ? ({ signal }) => loadReport(request, report, filters, offset, signal)
            : skipToken,
        retry: false,
        gcTime: 0,
    })

    if (query.isError) {
        const forbidden = query.error instanceof ApiError && query.error.status === 403

        return (
            <div className="space-y-2">
                <p role="alert">
                    {forbidden
                        ? 'Нет доступа к аналитике.'
                        : 'Не удалось загрузить отчёт. Проверьте параметры и повторите запрос.'}
                </p>
                {!forbidden && (
                    <Button variant="outline" onClick={() => void query.refetch()}>
                        Повторить
                    </Button>
                )}
            </div>
        )
    }

    if (!query.data) {
        return <p role="status">Загружаем отчёт…</p>
    }

    const { headers, rows } = query.data
    const visible = rows.slice(0, pageSize)
    const last = rows.length <= pageSize || offset >= 1000000

    return (
        <div className="min-w-0 space-y-3" aria-busy={query.isFetching}>
            {visible.length === 0 ? (
                <p role="status">Нет данных по выбранным условиям.</p>
            ) : (
                <Table>
                    <TableHeader>
                        <TableRow>
                            {headers.map((title) => (
                                <TableHead key={title}>{title}</TableHead>
                            ))}
                        </TableRow>
                    </TableHeader>
                    <TableBody>
                        {visible.map((row, index) => (
                            <TableRow key={offset + index}>
                                {row.map((value, column) => (
                                    <TableCell className="tabular-nums" key={headers[column]}>
                                        {value ?? '—'}
                                    </TableCell>
                                ))}
                            </TableRow>
                        ))}
                    </TableBody>
                </Table>
            )}
            <div className="flex flex-wrap items-center gap-3">
                <Button
                    variant="outline"
                    disabled={!offset}
                    onClick={() => onPage(offset - pageSize)}
                >
                    Назад
                </Button>
                <span className="text-sm">Страница {offset / pageSize + 1}</span>
                <Button variant="outline" disabled={last} onClick={() => onPage(offset + pageSize)}>
                    Далее
                </Button>
                <Button
                    variant="ghost"
                    disabled={query.isFetching}
                    onClick={() => void query.refetch()}
                >
                    Обновить
                </Button>
            </div>
        </div>
    )
}
