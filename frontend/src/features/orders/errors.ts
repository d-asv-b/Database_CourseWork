import { ApiError } from '@/shared/api/error'

const unknownResult = 'Результат неизвестен. Проверьте список ордеров'

export function isDefiniteRejection(error: unknown) {
    return (
        error instanceof ApiError &&
        error.code !== 'SESSION_CLOSED' &&
        error.status >= 400 &&
        error.status < 500 &&
        error.status !== 408
    )
}

export function orderError(error: unknown) {
    if (error instanceof ApiError) {
        switch (error.code) {
            case 'ACCOUNT_BLOCKED':
                return 'Счёт заблокирован администратором'
            case 'INSUFFICIENT_FUNDS':
                return 'Недостаточно доступных средств'
            case 'INVALID_ORDER':
                return 'Заявка не соответствует правилам рынка'
            case 'INVALID_ORDER_STATE':
                return 'Заявка уже исполнена или отменена'
            case 'MARKET_NOT_FOUND':
                return 'Торговая пара недоступна'
            case 'ORDER_REQUEST_CONFLICT':
                return 'Ключ заявки уже использован для другой операции'
            case 'COMMIT_UNKNOWN':
            case 'SESSION_CLOSED':
                return unknownResult
        }
        if (error.status === 401) {
            return 'Сессия истекла. Обновите страницу.'
        }
        if (isDefiniteRejection(error)) {
            return 'Сервер отклонил заявку'
        }
    }
    return unknownResult
}

export function cancelOrderError(error: unknown) {
    if (error instanceof ApiError) {
        if (error.code === 'INVALID_ORDER_STATE') {
            return 'Ордер нельзя отменить: заявка уже исполнена или отменена либо обрабатывается на рынке'
        }
        if (error.status === 409) {
            return 'Не удалось отменить ордер. Попробуйте ещё раз.'
        }
        if (error.status === 404 || error.code === 'ORDER_NOT_FOUND') {
            return 'Ордер не найден'
        }
        if (error.status === 403 || error.code === 'NOT_OWNER') {
            return 'Нет доступа к ордеру'
        }
        if (error.status === 401) {
            return 'Сессия истекла. Обновите страницу.'
        }
        return 'Не удалось отменить ордер. Попробуйте ещё раз.'
    }
    return 'Не удалось отменить ордер. Проверьте соединение.'
}
