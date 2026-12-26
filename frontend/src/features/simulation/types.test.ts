import { describe, expect, it } from 'vitest'
import { ApiError } from '@/shared/api/error'
import {
    canRun,
    commandLabels,
    expectedState,
    parseSimulationState,
    stateLabels,
    type SimulationCommand,
    type SimulationState,
} from './types'

const states: SimulationState[] = ['STOPPED', 'RUNNING', 'PAUSED']
const commands: SimulationCommand[] = ['start', 'pause', 'resume', 'stop']

describe('simulation types', () => {
    it('localizes commands and states', () => {
        expect(commandLabels).toEqual({
            start: 'Запустить',
            pause: 'Приостановить',
            resume: 'Возобновить',
            stop: 'Остановить',
        })
        expect(stateLabels).toEqual({
            STOPPED: 'Остановлена',
            RUNNING: 'Запущена',
            PAUSED: 'Приостановлена',
        })
    })

    it('allows only transitions supported by the backend', () => {
        const allowed = {
            STOPPED: { start: true, pause: false, resume: false, stop: true },
            RUNNING: { start: false, pause: true, resume: false, stop: true },
            PAUSED: { start: false, pause: false, resume: true, stop: true },
        }

        for (const state of states) {
            for (const command of commands) {
                expect(canRun(state, command)).toBe(allowed[state][command])
            }
        }
    })

    it('returns the state expected after each command', () => {
        expect(expectedState('start')).toBe('RUNNING')
        expect(expectedState('pause')).toBe('PAUSED')
        expect(expectedState('resume')).toBe('RUNNING')
        expect(expectedState('stop')).toBe('STOPPED')
    })

    it('parses a valid state response', () => {
        for (const state of states) {
            expect(parseSimulationState({ state })).toBe(state)
        }
        expect(parseSimulationState({ state: 'RUNNING', extra: true })).toBe('RUNNING')
    })

    it.each([
        null,
        undefined,
        'RUNNING',
        1,
        [],
        {},
        { state: null },
        { state: 1 },
        { state: 'running' },
        { state: 'INVALID' },
        { status: 'RUNNING' },
    ])('rejects an invalid state response: %j', (value) => {
        expect(() => parseSimulationState(value)).toThrow(ApiError)
        expect(() => parseSimulationState(value)).toThrow('Некорректное состояние симуляции')
    })
})
