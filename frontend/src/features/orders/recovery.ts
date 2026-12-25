import { z } from 'zod'
import { fields } from './schemas'

const attempt = z.object({ key: z.uuid(), draft: fields })
export type Attempt = z.infer<typeof attempt>

// Только текущая вкладка. При недоступном хранилище сохраняем команду до перезагрузки.
const memory = new Map<string, Attempt>()

export function readAttempt(id: string) {
    try {
        const raw = sessionStorage.getItem(id)
        if (raw) {
            return attempt.parse(JSON.parse(raw))
        }
    } catch {
        // Недоступное хранилище или повреждённая запись.
    }

    return memory.get(id)
}

export function saveAttempt(id: string, value: Attempt) {
    memory.set(id, value)

    try {
        sessionStorage.setItem(id, JSON.stringify(value))
    } catch {
        // Копия остаётся в памяти.
    }
}

export function clearAttempt(id: string, key: string) {
    if (readAttempt(id)?.key !== key) {
        return
    }

    memory.delete(id)

    try {
        sessionStorage.removeItem(id)
    } catch {
        // Хранилище недоступно.
    }
}
