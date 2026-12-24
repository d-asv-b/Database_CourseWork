import type { components } from './generated'

type ErrorBody = components['schemas']['Error']

export class ApiError extends Error implements ErrorBody {
    readonly status: number
    readonly code: string
    readonly correlation_id: string

    constructor(status: number, code: string, message: string, correlationId = '') {
        super(message)
        this.name = 'ApiError'
        this.status = status
        this.code = code
        this.correlation_id = correlationId
    }
}

function isErrorBody(value: unknown): value is ErrorBody {
    if (typeof value !== 'object' || value === null) {
        return false
    }

    const hasCode = 'code' in value && typeof value.code === 'string'
    const hasMessage = 'message' in value && typeof value.message === 'string'
    const hasId = 'correlation_id' in value && typeof value.correlation_id === 'string'

    return hasCode && hasMessage && hasId
}

export async function readResponse(response: Response): Promise<unknown> {
    if (response.status === 204) {
        return
    }

    const correlationId = response.headers.get('X-Correlation-Id') ?? ''
    let data: unknown

    try {
        data = await response.json()
    } catch (error) {
        if (!(error instanceof SyntaxError)) {
            throw error
        }
        if (response.ok) {
            throw new ApiError(
                response.status,
                'INVALID_RESPONSE',
                'Сервер вернул некорректный JSON.',
                correlationId,
            )
        }
    }

    if (response.ok) {
        return data
    }

    if (isErrorBody(data)) {
        throw new ApiError(response.status, data.code, data.message, data.correlation_id)
    }

    throw new ApiError(
        response.status,
        `HTTP_${response.status}`,
        `Ошибка HTTP ${response.status}.`,
        correlationId,
    )
}

export function transportError(error: unknown): Error {
    const aborted = error instanceof Error && error.name === 'AbortError'
    if (error instanceof ApiError || aborted) {
        return error
    }

    if (error instanceof Error && error.name === 'TimeoutError') {
        return new ApiError(0, 'TIMEOUT', 'Превышено время ожидания ответа.')
    }

    return new ApiError(0, 'NETWORK_ERROR', 'Не удалось получить ответ сервера.')
}
