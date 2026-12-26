import { isUnknownOutcome, simulationErrorMessage } from '@/features/simulation/errors'
import { useSimulation } from '@/features/simulation/hooks/useSimulation'
import {
    canRun,
    commandLabels,
    stateLabels,
    type SimulationCommand,
} from '@/features/simulation/types'
import { Button } from '@/shared/ui/button'
import { formatUtc } from '@/shared/utils/datetime'

const commands: readonly SimulationCommand[] = ['start', 'pause', 'resume', 'stop']

function formatUpdatedAt(updatedAt: number) {
    return `${formatUtc(new Date(updatedAt).toISOString())} UTC`
}

export function SimulationPage() {
    const {
        state,
        updatedAt,
        isFetching,
        queryError,
        pending,
        reconciling,
        canCommand,
        run,
        refresh,
        result,
    } = useSimulation()
    const hasState = state !== undefined
    const loading = !hasState && isFetching && queryError === null
    const loadError = !hasState && queryError !== null
    const stale = hasState && queryError !== null
    const pendingCommand = pending !== null
    const commandsBlocked = pendingCommand || !canCommand
    const refreshDisabled = isFetching || pendingCommand
    const commandResult = pendingCommand ? null : result
    const resultError = commandResult?.error ?? null
    const unknownResult = resultError !== null && isUnknownOutcome(resultError)
    const resultLabel = commandResult ? commandLabels[commandResult.command] : ''

    let stateFact = ''
    if (unknownResult && state !== undefined) {
        stateFact =
            !reconciling && queryError === null
                ? `Текущий статус «${stateLabels[state]}» — подтверждённое состояние симуляции.`
                : `Показанный статус «${stateLabels[state]}» — последнее известное состояние симуляции.`
    }

    return (
        <section className="mx-auto max-w-5xl space-y-4" aria-busy={isFetching || pendingCommand}>
            <div className="flex flex-wrap items-center justify-between gap-3">
                <h2>Симуляция</h2>
                <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={refreshDisabled}
                    onClick={refresh}
                >
                    Обновить
                </Button>
            </div>
            {hasState && (
                <div className="space-y-1">
                    <p>
                        Текущий статус: <span className="font-medium">{stateLabels[state]}</span>
                    </p>
                    <p className="text-sm text-muted-foreground">
                        {updatedAt > 0
                            ? `Последнее успешное обновление: ${formatUpdatedAt(updatedAt)}`
                            : 'Успешных обновлений ещё не было'}
                    </p>
                </div>
            )}
            {loading && (
                <p role="status" className="text-sm text-muted-foreground">
                    Загрузка состояния симуляции…
                </p>
            )}
            {loadError && (
                <div
                    role="alert"
                    className="flex flex-wrap items-center gap-2 text-sm text-warning"
                >
                    Не удалось загрузить состояние симуляции
                    <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={isFetching}
                        onClick={refresh}
                    >
                        {isFetching ? 'Загрузка…' : 'Повторить'}
                    </Button>
                </div>
            )}
            {stale && (
                <p role="alert" className="text-sm wrap-anywhere text-warning">
                    Не удалось обновить состояние симуляции. Показаны последние известные данные.
                </p>
            )}
            {pendingCommand && (
                <p role="status" className="text-sm wrap-anywhere text-muted-foreground">
                    Выполняется команда «{commandLabels[pending]}»…
                </p>
            )}
            {commandResult && resultError === null && (
                <p role="status" className="text-sm wrap-anywhere">
                    Команда «{resultLabel}» выполнена
                </p>
            )}
            {commandResult && resultError !== null && (
                <div role="alert" className="space-y-1 text-sm wrap-anywhere text-destructive">
                    <p>{simulationErrorMessage(resultError)}</p>
                    {unknownResult && stateFact !== '' && (
                        <p className="text-warning">
                            {stateFact} Это не подтверждает успех команды «{resultLabel}».
                        </p>
                    )}
                </div>
            )}
            <div role="group" aria-label="Управление симуляцией" className="flex flex-wrap gap-2">
                {commands.map((command) => {
                    const unavailable = !hasState || !canRun(state, command)
                    const disabled = commandsBlocked || unavailable
                    const variant = command === 'start' ? 'default' : 'outline'

                    return (
                        <Button
                            key={command}
                            type="button"
                            variant={variant}
                            disabled={disabled}
                            onClick={() => void run(command).catch(() => undefined)}
                        >
                            {commandLabels[command]}
                        </Button>
                    )
                })}
            </div>
            <div className="space-y-1 rounded-md border bg-card p-4 text-sm wrap-anywhere text-muted-foreground">
                <p>
                    После перезапуска сервера запущенная симуляция переходит в паузу. Чтобы
                    продолжить генерацию, явно нажмите «Возобновить».
                </p>
                <p>
                    При остановке уже принятая команда завершается, а открытые заявки и проведённые
                    сделки сохраняются.
                </p>
            </div>
        </section>
    )
}
