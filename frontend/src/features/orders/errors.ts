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
