import { ApiError } from '@/shared/api/error'

const sessionMessage = 'Сессия истекла. Обновите страницу.'
const forbiddenMessage = 'Недостаточно прав для управления рынками'
const notFoundMessage = 'Рынок не найден'
const assetNotFoundMessage = 'Один из активов не найден'
const invalidPairMessage = 'Базовый и котируемый активы должны различаться'
const invalidParametersMessage =
    'Некорректные параметры торгов: проверьте шаг цены, шаг количества и минимальный объём'
const invalidStatusMessage = 'Некорректный статус рынка'
const activeMessage = 'Параметры можно изменить только у неактивного рынка'
const openOrdersMessage =
    'На рынке есть открытые заявки. Закройте их или дождитесь отмены и повторите'
const conflictMessage =
    'Рынок с такой парой активов уже существует или данные устарели. Обновите список'
const constraintMessage = 'Рынок с такими данными уже существует'
const invalidRequestMessage = 'Некорректный запрос на изменение рынка'
const invalidIdMessage = 'Некорректный идентификатор рынка'
const unknownMessage = 'Результат изменения неизвестен. Проверьте список рынков.'
const networkMessage =
    'Нет связи с сервером. Результат изменения неизвестен — проверьте список рынков.'

export function marketErrorMessage(error: unknown): string {
    if (error instanceof ApiError) {
        switch (error.code) {
            case 'INVALID_PAIR':
                return invalidPairMessage
            case 'INVALID_MARKET_PARAMETERS':
                return invalidParametersMessage
            case 'INVALID_MARKET_STATUS':
                return invalidStatusMessage
            case 'ASSET_NOT_FOUND':
                return assetNotFoundMessage
            case 'MARKET_NOT_FOUND':
                return notFoundMessage
            case 'MARKET_ACTIVE':
                return activeMessage
            case 'MARKET_HAS_OPEN_ORDERS':
                return openOrdersMessage
            case 'CONFLICT':
                return conflictMessage
            case 'CONSTRAINT_VIOLATION':
                return constraintMessage
            case 'FORBIDDEN':
                return forbiddenMessage
            case 'INVALID_ID':
                return invalidIdMessage
            case 'INVALID_JSON':
            case 'BAD_REQUEST':
            case 'UNSUPPORTED_MEDIA_TYPE':
                return invalidRequestMessage
            case 'INVALID_TOKEN':
            case 'SESSION_CLOSED':
            case 'SESSION_CHANGED':
                return sessionMessage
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
        if (error.status === 404) {
            return notFoundMessage
        }
        if (error.status === 409) {
            return conflictMessage
        }
        if (error.status === 422) {
            return invalidParametersMessage
        }
        if (error.status === 400 || error.status === 415) {
            return invalidRequestMessage
        }
        if (error.status === 0 || error.status >= 500) {
            return unknownMessage
        }

        return 'Не удалось изменить рынок. Попробуйте ещё раз.'
    }

    return networkMessage
}
