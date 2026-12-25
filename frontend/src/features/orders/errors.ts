import { ApiError } from '@/shared/api/error'

export function isDefiniteRejection(error: unknown) {
    return (
        error instanceof ApiError &&
        error.status >= 400 &&
        error.status < 500 &&
        error.status !== 408
    )
}

export function orderError(error: unknown) {
    if (error instanceof ApiError) {
        switch (error.code) {
            case 'INSUFFICIENT_FUNDS':
                return 'Недостаточно доступных средств'
            case 'INVALID_ORDER':
                return 'Заявка не соответствует правилам рынка'
            case 'MARKET_NOT_FOUND':
                return 'Торговая пара недоступна'
            case 'ORDER_REQUEST_CONFLICT':
                return 'Ключ заявки уже использован для другой операции'
        }
        if (isDefiniteRejection(error)) {
            return 'Сервер отклонил заявку'
        }
    }
    return 'Результат отправки неизвестен.'
}

export function cancelOrderError(error: unknown) {
    if (error instanceof ApiError) {
        if (error.status === 409 || error.code === 'INVALID_ORDER_STATE') {
            return 'Ордер уже исполнен или отменён, либо на рынке обрабатывается другой ордер'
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
