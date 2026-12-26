import { ApiError } from '@/shared/api/error'
import type { components } from '@/shared/api/generated'

export type SimulationResponse =
    components['responses']['SimulationState']['content']['application/json']
export type SimulationState = SimulationResponse['state']
export type SimulationCommand = 'start' | 'pause' | 'resume' | 'stop'

export const commandLabels: Record<SimulationCommand, string> = {
    start: 'Запустить',
    pause: 'Приостановить',
    resume: 'Возобновить',
    stop: 'Остановить',
}

export const stateLabels: Record<SimulationState, string> = {
    STOPPED: 'Остановлена',
    RUNNING: 'Запущена',
    PAUSED: 'Приостановлена',
}

const allowedStates: Record<Exclude<SimulationCommand, 'stop'>, SimulationState> = {
    start: 'STOPPED',
    pause: 'RUNNING',
    resume: 'PAUSED',
}

const expectedStates: Record<SimulationCommand, SimulationState> = {
    start: 'RUNNING',
    pause: 'PAUSED',
    resume: 'RUNNING',
    stop: 'STOPPED',
}

function isSimulationState(value: unknown): value is SimulationState {
    return value === 'STOPPED' || value === 'RUNNING' || value === 'PAUSED'
}

export function canRun(state: SimulationState, command: SimulationCommand): boolean {
    if (command === 'stop') {
        return true
    }

    return allowedStates[command] === state
}

export function expectedState(command: SimulationCommand): SimulationState {
    return expectedStates[command]
}

export function parseSimulationState(value: unknown): SimulationState {
    if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
        const record = value as Record<string, unknown>
        if (Object.hasOwn(record, 'state') && isSimulationState(record.state)) {
            return record.state
        }
    }

    throw new ApiError(200, 'INVALID_RESPONSE', 'Некорректное состояние симуляции.')
}
