// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { isUnknownOutcome, simulationErrorMessage } from './errors'
import { commandLabels, stateLabels, type SimulationCommand, type SimulationState } from './types'
import { SimulationPage } from '@/pages/admin/SimulationPage'
import { ApiError } from '@/shared/api/error'

const mocks = vi.hoisted(() => ({ useSimulation: vi.fn() }))

vi.mock('@/features/simulation/hooks/useSimulation', () => ({
    useSimulation: mocks.useSimulation,
}))

interface HookState {
    state: SimulationState | undefined
    updatedAt: number
    isFetching: boolean
    queryError: unknown | null
    pending: SimulationCommand | null
    canCommand: boolean
    reconciling: boolean
    run: ReturnType<typeof vi.fn>
    refresh: ReturnType<typeof vi.fn>
    result: { command: SimulationCommand; error: unknown | null } | null
}

const commands: readonly SimulationCommand[] = ['start', 'pause', 'resume', 'stop']
const updatedAt = Date.UTC(2026, 0, 2, 1, 2, 3)
const updatedText = 'Последнее успешное обновление: 01:02:03 UTC'

function makeHook(overrides: Partial<HookState> = {}): HookState {
    return {
        state: 'STOPPED',
        updatedAt,
        isFetching: false,
        queryError: null,
        pending: null,
        canCommand: true,
        reconciling: false,
        run: vi.fn().mockResolvedValue(undefined),
        refresh: vi.fn(),
        result: null,
        ...overrides,
    }
}

function setHook(overrides: Partial<HookState> = {}) {
    const hook = makeHook(overrides)
    mocks.useSimulation.mockReturnValue(hook)

    return hook
}

function button(name: string) {
    return screen.getByRole('button', { name })
}

function isDisabled(name: string) {
    return button(name).hasAttribute('disabled')
}

beforeEach(() => {
    mocks.useSimulation.mockReset()
})

afterEach(() => {
    cleanup()
    vi.unstubAllGlobals()
})

describe('SimulationPage', () => {
    it.each([
        {
            state: 'STOPPED' as const,
            enabled: ['start', 'stop'] as const,
            disabled: ['pause', 'resume'] as const,
        },
        {
            state: 'RUNNING' as const,
            enabled: ['pause', 'stop'] as const,
            disabled: ['start', 'resume'] as const,
        },
        {
            state: 'PAUSED' as const,
            enabled: ['resume', 'stop'] as const,
            disabled: ['start', 'pause'] as const,
        },
    ])(
        'shows the $state status, last update time, and only commands allowed in that state',
        ({ state, enabled, disabled }) => {
            setHook({ state })

            render(<SimulationPage />)

            expect(screen.getByRole('heading', { name: 'Симуляция', level: 2 })).toBeDefined()
            expect(screen.getByText(/Текущий статус/)).toBeDefined()
            expect(screen.getByText(stateLabels[state])).toBeDefined()
            expect(screen.getByText(updatedText)).toBeDefined()

            for (const command of commands) {
                expect(button(commandLabels[command])).toBeDefined()
            }
            for (const command of enabled) {
                expect(isDisabled(commandLabels[command])).toBe(false)
            }
            for (const command of disabled) {
                expect(isDisabled(commandLabels[command])).toBe(true)
            }
        },
    )

    it('runs only the clicked available command', async () => {
        const hook = setHook({ state: 'RUNNING' })
        const user = userEvent.setup()

        render(<SimulationPage />)

        await user.click(button(commandLabels.pause))

        expect(hook.run).toHaveBeenCalledTimes(1)
        expect(hook.run).toHaveBeenCalledWith('pause')

        fireEvent.click(button(commandLabels.resume))
        expect(hook.run).toHaveBeenCalledTimes(1)

        await user.click(button(commandLabels.stop))

        expect(hook.run).toHaveBeenCalledTimes(2)
        expect(hook.run).toHaveBeenLastCalledWith('stop')
    })

    it('shows a loading state and blocks all controls until the state arrives', async () => {
        const hook = setHook({
            state: undefined,
            updatedAt: 0,
            isFetching: true,
            canCommand: false,
        })

        render(<SimulationPage />)

        expect(screen.getByRole('heading', { name: 'Симуляция', level: 2 })).toBeDefined()
        expect(screen.getByText('Загрузка состояния симуляции…')).toBeDefined()
        expect(screen.queryByText(/Текущий статус/)).toBeNull()
        expect(screen.queryByText(/Последнее успешное обновление/)).toBeNull()
        expect(isDisabled('Обновить')).toBe(true)

        for (const command of commands) {
            expect(isDisabled(commandLabels[command])).toBe(true)
        }

        fireEvent.click(button('Обновить'))
        fireEvent.click(button(commandLabels.start))
        expect(hook.refresh).not.toHaveBeenCalled()
        expect(hook.run).not.toHaveBeenCalled()
    })

    it('shows a load error, keeps commands blocked, and retries the state query', async () => {
        const failure = new ApiError(503, 'DB_UNAVAILABLE', 'unavailable')
        const hook = setHook({
            state: undefined,
            updatedAt: 0,
            queryError: failure,
            canCommand: false,
        })
        const user = userEvent.setup()

        render(<SimulationPage />)

        expect(screen.getByText('Не удалось загрузить состояние симуляции')).toBeDefined()
        expect(screen.queryByText(/Текущий статус/)).toBeNull()
        expect(screen.queryByText('Загрузка состояния симуляции…')).toBeNull()
        expect(isDisabled('Обновить')).toBe(false)

        for (const command of commands) {
            expect(isDisabled(commandLabels[command])).toBe(true)
        }

        await user.click(button('Повторить'))

        expect(hook.refresh).toHaveBeenCalledTimes(1)
        expect(hook.run).not.toHaveBeenCalled()
    })

    it('keeps the error and locks the retry button while the failed load is retried', () => {
        const failure = new ApiError(503, 'DB_UNAVAILABLE', 'unavailable')
        setHook({
            state: undefined,
            updatedAt: 0,
            isFetching: true,
            queryError: failure,
            canCommand: false,
        })

        render(<SimulationPage />)

        expect(screen.getByText('Не удалось загрузить состояние симуляции')).toBeDefined()
        expect(screen.queryByText('Загрузка состояния симуляции…')).toBeNull()
        expect(isDisabled('Загрузка…')).toBe(true)
        expect(isDisabled('Обновить')).toBe(true)
    })

    it('keeps known state visible when a refresh fails, blocks commands, and allows refresh', async () => {
        const failure = new ApiError(503, 'DB_UNAVAILABLE', 'unavailable')
        const hook = setHook({ state: 'PAUSED', queryError: failure, canCommand: false })
        const user = userEvent.setup()

        render(<SimulationPage />)

        expect(
            screen.getByText(
                'Не удалось обновить состояние симуляции. Показаны последние известные данные.',
            ),
        ).toBeDefined()
        expect(screen.getByText(stateLabels.PAUSED)).toBeDefined()
        expect(screen.getByText(updatedText)).toBeDefined()
        expect(isDisabled('Обновить')).toBe(false)

        for (const command of commands) {
            expect(isDisabled(commandLabels[command])).toBe(true)
        }

        await user.click(button('Обновить'))

        expect(hook.refresh).toHaveBeenCalledTimes(1)
        expect(hook.run).not.toHaveBeenCalled()
    })

    it('disables all commands and refresh while a command is pending', async () => {
        const hook = setHook({
            state: 'RUNNING',
            pending: 'pause',
            canCommand: true,
            result: { command: 'start', error: null },
        })

        render(<SimulationPage />)

        expect(screen.getByText('Выполняется команда «Приостановить»…')).toBeDefined()
        expect(screen.queryByText('Команда «Запустить» выполнена')).toBeNull()
        expect(isDisabled('Обновить')).toBe(true)

        for (const command of commands) {
            expect(isDisabled(commandLabels[command])).toBe(true)
        }

        fireEvent.click(button('Обновить'))
        for (const command of commands) {
            fireEvent.click(button(commandLabels[command]))
        }

        expect(hook.refresh).not.toHaveBeenCalled()
        expect(hook.run).not.toHaveBeenCalled()
    })

    it('confirms a successful command separately from the current state', () => {
        setHook({
            state: 'RUNNING',
            result: { command: 'start', error: null },
        })

        render(<SimulationPage />)

        expect(screen.getByText('Команда «Запустить» выполнена')).toBeDefined()
        expect(screen.getByText(stateLabels.RUNNING)).toBeDefined()
        expect(screen.queryByRole('alert')).toBeNull()
    })

    it('shows a known command error without claiming the command succeeded', () => {
        const failure = new ApiError(422, 'INVALID_SIMULATION_CONFIG', 'raw server text')
        setHook({
            state: 'STOPPED',
            result: { command: 'start', error: failure },
        })

        expect(isUnknownOutcome(failure)).toBe(false)

        render(<SimulationPage />)

        const alert = screen.getByRole('alert')
        expect(alert.textContent).toContain(simulationErrorMessage(failure))
        expect(alert.textContent).toContain('Некорректная конфигурация симуляции')
        expect(screen.queryByText(/выполнена/)).toBeNull()
        expect(screen.queryByText(/не подтверждает успех команды/)).toBeNull()
        expect(screen.getByText(stateLabels.STOPPED)).toBeDefined()
    })

    it('distinguishes the confirmed state from command success for an unknown outcome', () => {
        const failure = new ApiError(504, 'DB_TIMEOUT', 'timeout')
        setHook({
            state: 'RUNNING',
            result: { command: 'pause', error: failure },
        })

        expect(isUnknownOutcome(failure)).toBe(true)

        render(<SimulationPage />)

        const alert = screen.getByRole('alert')
        expect(alert.textContent).toContain(simulationErrorMessage(failure))
        expect(alert.textContent).toContain(
            'Текущий статус «Запущена» — подтверждённое состояние симуляции.',
        )
        expect(alert.textContent).toContain('Это не подтверждает успех команды «Приостановить».')
        expect(screen.queryByText(/выполнена/)).toBeNull()
        expect(screen.getByText(updatedText)).toBeDefined()
    })

    it('calls the state last known while the clarifying GET is still pending', () => {
        const failure = new ApiError(504, 'DB_TIMEOUT', 'timeout')
        setHook({
            state: 'RUNNING',
            reconciling: true,
            result: { command: 'pause', error: failure },
        })

        render(<SimulationPage />)

        const alert = screen.getByRole('alert')
        expect(alert.textContent).toContain(simulationErrorMessage(failure))
        expect(alert.textContent).toContain(
            'Показанный статус «Запущена» — последнее известное состояние симуляции.',
        )
        expect(alert.textContent).toContain('Это не подтверждает успех команды «Приостановить».')
        expect(screen.queryByText(/подтверждённое состояние/)).toBeNull()
        expect(screen.queryByText(/выполнена/)).toBeNull()
    })

    it('calls the state last known when an unknown outcome also has a failed refresh', () => {
        const failure = new ApiError(504, 'DB_TIMEOUT', 'timeout')
        const queryFailure = new ApiError(503, 'DB_UNAVAILABLE', 'unavailable')
        setHook({
            state: 'RUNNING',
            queryError: queryFailure,
            result: { command: 'pause', error: failure },
        })

        render(<SimulationPage />)

        expect(screen.getAllByRole('alert')).toHaveLength(2)
        expect(
            screen.getByText(
                'Не удалось обновить состояние симуляции. Показаны последние известные данные.',
            ),
        ).toBeDefined()
        expect(
            screen.getByText(
                /Показанный статус «Запущена» — последнее известное состояние симуляции\./,
            ),
        ).toBeDefined()
        expect(screen.queryByText(/подтверждённое состояние/)).toBeNull()
        expect(screen.getByText(/не подтверждает успех команды «Приостановить»/)).toBeDefined()
        expect(screen.queryByText(/выполнена/)).toBeNull()
    })

    it('disables refresh while the state is being fetched', () => {
        const hook = setHook({ state: 'STOPPED', isFetching: true })

        render(<SimulationPage />)

        expect(isDisabled('Обновить')).toBe(true)
        expect(screen.getByText(stateLabels.STOPPED)).toBeDefined()
        expect(screen.getByText(updatedText)).toBeDefined()

        fireEvent.click(button('Обновить'))
        expect(hook.refresh).not.toHaveBeenCalled()
    })

    it('reports that no successful update has happened yet when updatedAt is zero', () => {
        setHook({ state: 'STOPPED', updatedAt: 0 })

        render(<SimulationPage />)

        expect(screen.getByText('Успешных обновлений ещё не было')).toBeDefined()
        expect(screen.queryByText(/1970/)).toBeNull()
        expect(screen.queryByText(/Последнее успешное обновление/)).toBeNull()
    })

    it('explains pause after restart and that stopping keeps orders and trades', () => {
        setHook({ state: 'STOPPED' })

        render(<SimulationPage />)

        expect(
            screen.getByText(/После перезапуска сервера запущенная симуляция переходит в паузу/),
        ).toBeDefined()
        expect(screen.getByText(/«Возобновить»/)).toBeDefined()
        expect(
            screen.getByText(
                /При остановке уже принятая команда завершается, а открытые заявки и проведённые сделки сохраняются/,
            ),
        ).toBeDefined()
    })

    it('does not perform HTTP requests itself', async () => {
        const fetchSpy = vi.fn()
        vi.stubGlobal('fetch', fetchSpy)
        const hook = setHook({ state: 'STOPPED' })
        const user = userEvent.setup()

        render(<SimulationPage />)

        await user.click(button(commandLabels.start))
        await user.click(button('Обновить'))

        expect(fetchSpy).not.toHaveBeenCalled()
        expect(hook.run).toHaveBeenCalledWith('start')
        expect(hook.refresh).toHaveBeenCalledTimes(1)
    })
})
