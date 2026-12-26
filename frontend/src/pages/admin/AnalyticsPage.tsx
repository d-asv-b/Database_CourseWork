import { useState } from 'react'
import {
    initialFilters,
    minutes,
    reports,
    validate,
    type Report,
    type Filters,
} from '@/features/analytics/reports'
import { Results } from '@/features/analytics/Results'
import { Button } from '@/shared/ui/button'
import { Input } from '@/shared/ui/input'

function ReportView({ report }: { report: Report }) {
    const [filters, setFilters] = useState(initialFilters)
    const [offset, setOffset] = useState(0)
    const error = validate(report, filters)

    function change(patch: Partial<Filters>) {
        setOffset(0)
        setFilters({ ...filters, ...patch })
    }

    return (
        <>
            <div className="grid min-w-0 gap-3 sm:grid-cols-2 xl:grid-cols-4">
                {report !== 'book' && (
                    <>
                        <label className="min-w-0 text-sm">
                            С (UTC)
                            <Input
                                type="datetime-local"
                                value={filters.from}
                                onChange={(e) => change({ from: e.target.value })}
                            />
                        </label>
                        <label className="min-w-0 text-sm">
                            До (UTC, не включая)
                            <Input
                                type="datetime-local"
                                value={filters.to}
                                onChange={(e) => change({ to: e.target.value })}
                            />
                        </label>
                        <label className="flex flex-col text-sm">
                            Интервал
                            <select
                                className="h-9 rounded-md border bg-background px-3"
                                value={filters.interval}
                                onChange={(e) =>
                                    change({ interval: e.target.value as Filters['interval'] })
                                }
                            >
                                {Object.keys(minutes).map((key) => (
                                    <option key={key}>{key}</option>
                                ))}
                            </select>
                        </label>
                    </>
                )}
                {report !== 'transfers' && (
                    <label className="min-w-0 text-sm">
                        ID рынка
                        <Input
                            inputMode="numeric"
                            placeholder="Все рынки"
                            value={filters.market}
                            onChange={(e) => change({ market: e.target.value.trim() })}
                        />
                    </label>
                )}
            </div>
            {report === 'book' && (
                <p className="text-sm text-muted-foreground">
                    Текущий снимок стакана. Прочерк означает, что цена или спред не определены.
                </p>
            )}
            {error ? (
                <p role="alert">{error}</p>
            ) : (
                <Results report={report} filters={filters} offset={offset} onPage={setOffset} />
            )}
        </>
    )
}

export function AnalyticsPage() {
    const [report, setReport] = useState<Report>('trades')

    return (
        <section className="min-w-0 space-y-5">
            <h2 className="text-xl font-semibold">Аналитика</h2>
            <div className="flex flex-wrap gap-2">
                {(Object.keys(reports) as Report[]).map((key) => (
                    <Button
                        key={key}
                        aria-pressed={key === report}
                        variant={key === report ? 'default' : 'outline'}
                        onClick={() => setReport(key)}
                    >
                        {reports[key]}
                    </Button>
                ))}
            </div>
            <ReportView key={report} report={report} />
        </section>
    )
}
