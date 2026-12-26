import { ApiError } from '@/shared/api/error'

const unknownResult = 'Результат перевода неизвестен. Повторите операцию с тем же ключом.'

// Повторяем уже отправленную операцию: отказ отдельного HTTP-запроса не доказывает её исход.
export const unknownTransferMessage = unknownResult

export function isDefiniteRejection(error: unknown) {
    return (
        error instanceof ApiError &&
        error.code !== 'SESSION_CLOSED' &&
        error.status >= 400 &&
        error.status < 500 &&
        error.status !== 408
    )
}

// Исход неизвестной операции подтверждает только сохранённый сервером отказ TRANSFER_REJECTED.
export function isConfirmedRetryRejection(error: unknown) {
    return error instanceof ApiError && error.code === 'TRANSFER_REJECTED'
}

export function transferError(error: unknown) {
    if (error instanceof ApiError) {
        switch (error.code) {
            case 'ACCOUNT_BLOCKED':
                return 'Счёт заблокирован администратором'
            case 'INVALID_TRANSFER':
                return 'Сумма должна быть положительной и соответствовать точности актива'
            case 'ASSET_NOT_FOUND':
                return 'Актив не найден'
            case 'IDEMPOTENCY_CONFLICT':
                return 'Ключ операции уже использован для другого перевода'
            case 'TRANSFER_REJECTED':
                return 'Сервер отклонил перевод'
            case 'INVALID_IDEMPOTENCY_KEY':
                return 'Некорректный ключ операции'
            case 'INVALID_JSON':
            case 'BAD_REQUEST':
                return 'Некорректный запрос на перевод'
            case 'UNSUPPORTED_MEDIA_TYPE':
                return 'Некорректный формат запроса'
            case 'COMMIT_UNKNOWN':
            case 'SESSION_CLOSED':
                return unknownResult
        }

        if (error.status === 401) {
            return 'Сессия истекла. Обновите страницу.'
        }

        if (isDefiniteRejection(error)) {
            return 'Сервер отклонил перевод'
        }
    }

    return unknownResult
}
