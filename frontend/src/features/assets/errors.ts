import { ApiError } from '@/shared/api/error'

const sessionMessage = 'Сессия истекла. Обновите страницу.'
const forbiddenMessage = 'Недостаточно прав для управления активами'
const notFoundMessage = 'Актив не найден'
const invalidMessage =
    'Некорректные данные актива: проверьте символ, имя и число знаков после запятой'
const conflictMessage =
    'Актив уже изменён или конфликтует с существующими данными. Обновите список и повторите'
const symbolTakenMessage = 'Символ уже занят другим активом'
const unknownMessage = 'Результат сохранения неизвестен. Проверьте список активов.'
const networkMessage =
    'Нет связи с сервером. Результат сохранения неизвестен — проверьте список активов.'

export type AssetOperation = 'create' | 'edit'

export function assetErrorMessage(error: unknown, operation: AssetOperation = 'edit'): string {
    const conflict = operation === 'create' ? symbolTakenMessage : conflictMessage

    if (error instanceof ApiError) {
        switch (error.code) {
            case 'INVALID_ASSET':
                return invalidMessage
            case 'ASSET_NOT_FOUND':
                return notFoundMessage
            case 'ASSET_PRECISION_IN_USE':
                return 'Точность актива нельзя изменить: актив уже используется в рынках или счетах'
            case 'CONFLICT':
                return conflict
            case 'CONSTRAINT_VIOLATION':
                return 'Актив с такими данными уже существует'
            case 'FORBIDDEN':
                return forbiddenMessage
            case 'INVALID_ID':
                return 'Некорректный идентификатор актива'
            case 'INVALID_JSON':
            case 'BAD_REQUEST':
            case 'UNSUPPORTED_MEDIA_TYPE':
                return 'Некорректный запрос на сохранение актива'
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
            return conflict
        }
        if (error.status === 422) {
            return invalidMessage
        }
        if (error.status === 400 || error.status === 415) {
            return 'Некорректный запрос на сохранение актива'
        }
        if (error.status === 0 || error.status >= 500) {
            return unknownMessage
        }

        return 'Не удалось сохранить актив. Попробуйте ещё раз.'
    }

    return networkMessage
}
