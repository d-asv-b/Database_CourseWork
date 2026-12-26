import { ApiError } from '@/shared/api/error'

const sessionMessage = 'Сессия истекла. Обновите страницу.'
const forbiddenMessage = 'Недостаточно прав для управления симуляцией'
const invalidConfigMessage =
    'Некорректная конфигурация симуляции. Проверьте настройки ботов и рынков.'
const invalidStateMessage = 'Команда недоступна в текущем состоянии симуляции. Обновите состояние.'
const busyMessage = 'Очередь команд симуляции заполнена. Повторите попытку позже.'
const unavailableMessage = 'Симуляция временно недоступна. Проверьте состояние симуляции.'
const invalidRequestMessage = 'Некорректный запрос команды симуляции'
const unknownMessage = 'Результат команды неизвестен. Проверьте состояние симуляции.'
const networkMessage =
    'Нет связи с сервером. Результат команды неизвестен — проверьте состояние симуляции.'
const genericMessage = 'Не удалось выполнить команду симуляции. Попробуйте ещё раз.'

// Исход неизвестен, если сервер мог принять команду до обрыва связи или ошибки ответа.
export function isUnknownOutcome(error: unknown): boolean {
    if (!(error instanceof ApiError)) {
        return true
    }

    switch (error.code) {
        case 'INVALID_SIMULATION_CONFIG':
        case 'INVALID_SIMULATION_STATE':
        case 'SIMULATION_BUSY':
        case 'FORBIDDEN':
        case 'INVALID_TOKEN':
        case 'SESSION_CLOSED':
        case 'SESSION_CHANGED':
        case 'INVALID_DTO':
        case 'INVALID_JSON':
        case 'BAD_REQUEST':
        case 'UNSUPPORTED_MEDIA_TYPE':
            return false
    }

    const definiteRejection = error.status >= 400 && error.status < 500 && error.status !== 408

    return !definiteRejection
}

export function simulationErrorMessage(error: unknown): string {
    if (error instanceof ApiError) {
        switch (error.code) {
            case 'INVALID_SIMULATION_CONFIG':
                return invalidConfigMessage
            case 'INVALID_SIMULATION_STATE':
                return invalidStateMessage
            case 'SIMULATION_BUSY':
                return busyMessage
            case 'SIMULATION_UNAVAILABLE':
                return unavailableMessage
            case 'FORBIDDEN':
                return forbiddenMessage
            case 'INVALID_TOKEN':
            case 'SESSION_CLOSED':
            case 'SESSION_CHANGED':
                return sessionMessage
            case 'INVALID_DTO':
            case 'INVALID_JSON':
            case 'BAD_REQUEST':
            case 'UNSUPPORTED_MEDIA_TYPE':
                return invalidRequestMessage
            case 'NETWORK_ERROR':
            case 'TIMEOUT':
                return networkMessage
            case 'COMMIT_UNKNOWN':
            case 'INTERNAL_ERROR':
            case 'DB_TIMEOUT':
            case 'DB_UNAVAILABLE':
            case 'DB_OVERLOADED':
            case 'DB_RETRYABLE':
            case 'INVALID_RESPONSE':
                return unknownMessage
        }

        if (error.status === 401) {
            return sessionMessage
        }
        if (error.status === 403) {
            return forbiddenMessage
        }
        if (error.status === 409) {
            return invalidStateMessage
        }
        if (error.status === 422) {
            return invalidConfigMessage
        }
        if (error.status === 400 || error.status === 415) {
            return invalidRequestMessage
        }
        if (error.status === 0) {
            return networkMessage
        }
        if (error.status === 408 || error.status === 429 || error.status >= 500) {
            return unknownMessage
        }

        return genericMessage
    }

    return networkMessage
}
