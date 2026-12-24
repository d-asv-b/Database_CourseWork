import { z } from 'zod'

const MAX_EMAIL_LENGTH = 254
const MAX_LOCAL_PART_LENGTH = 64
const MAX_NAME_LENGTH = 128
const MIN_PASSWORD_LENGTH = 15
const MAX_PASSWORD_LENGTH = 128
const MAX_LOGIN_PASSWORD_BYTES = MAX_PASSWORD_LENGTH * 4

function trimAscii(value: string) {
    return value.replace(/^[ \t\r\n\f\v]+|[ \t\r\n\f\v]+$/g, '')
}

// Стандартный input[type=email] отклоняет допустимую локальную часть в кавычках.
function validEmail(value: string) {
    const at = value.lastIndexOf('@')
    const invalidLength = at < 1 || at > MAX_LOCAL_PART_LENGTH || value.length > MAX_EMAIL_LENGTH
    if (invalidLength) {
        return false
    }

    const local = value.slice(0, at)
    const atom = /^[a-zA-Z0-9!#$%&'*+/=?^_`{|}~-]+$/
    const dotAtom = local.split('.').every((part) => atom.test(part))
    const quoted = /^"(?:[\x20-\x21\x23-\x5b\x5d-\x7e]|\\[ -~])*"$/.test(local)
    if (!dotAtom && !quoted) {
        return false
    }

    const labels = value.slice(at + 1).split('.')
    const label = /^[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?$/

    return labels.length >= 2 && labels.every((part) => label.test(part))
}

function validName(value: string) {
    const points = Array.from(value)
    const validLength = points.length >= 1 && points.length <= MAX_NAME_LENGTH

    return validLength && !/[\p{Cc}\p{Cs}]/u.test(value)
}

const email = z
    .string()
    .transform(trimAscii)
    .refine(validEmail, 'Введите корректный адрес электронной почты.')
    .transform((value) => value.toLowerCase())

export const loginSchema = z.object({
    email,
    password: z
        .string()
        .min(1, 'Введите пароль.')
        .refine(
            (value) => new TextEncoder().encode(value).length <= MAX_LOGIN_PASSWORD_BYTES,
            'Пароль слишком длинный.',
        ),
})

export const passwordHint = `От ${MIN_PASSWORD_LENGTH} до ${MAX_PASSWORD_LENGTH} символов. Пробелы учитываются.`

export const registrationSchema = z
    .object({
        name: z
            .string()
            .transform(trimAscii)
            .refine(
                validName,
                `Введите от 1 до ${MAX_NAME_LENGTH} символов без управляющих знаков.`,
            ),
        email,
        password: z.string().refine((value) => {
            const length = Array.from(value).length

            return length >= MIN_PASSWORD_LENGTH && length <= MAX_PASSWORD_LENGTH
        }, passwordHint),
        confirmation: z.string(),
    })
    .refine(({ password, confirmation }) => password === confirmation, {
        path: ['confirmation'],
        message: 'Пароли не совпадают.',
    })
    .transform(({ name, email, password }) => ({ name, email, password }))
