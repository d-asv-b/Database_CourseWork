import { ApiError } from '@/shared/api/error'

const timeout = 'Превышено время ожидания ответа сервера.'
const messages: Record<number, string> = {
    400: 'Неверный формат запроса. Проверьте введённые данные.',
    401: 'Неверная почта или пароль.',
    403: 'Сервер отклонил запрос. Обновите страницу и повторите попытку.',
    409: 'Не удалось создать аккаунт с этими данными. Проверьте почту или войдите.',
    422: 'Проверьте имя, адрес электронной почты и пароль.',
    429: 'Слишком много попыток. Попробуйте позже.',
    500: 'Внутренняя ошибка сервера.',
    503: 'Сервис временно недоступен.',
    504: timeout,
}

export function formError(error: unknown) {
    if (!(error instanceof ApiError)) {
        return 'Не удалось выполнить запрос. Попробуйте ещё раз.'
    }

    if (error.code === 'LOGIN_SESSION_REJECTED') {
        return 'Сервер не подтвердил сессию. Попробуйте войти ещё раз.'
    }

    if (error.status === 0) {
        return error.code === 'TIMEOUT' ? timeout : 'Проверьте подключение к серверу.'
    }

    const message = messages[error.status] ?? 'Сервер вернул неожиданный ответ.'
    const showId = error.status >= 500 && error.correlation_id

    return showId ? `${message} Код запроса: ${error.correlation_id}` : message
}
