const utcTime = new Intl.DateTimeFormat('ru-RU', { timeZone: 'UTC', timeStyle: 'medium' })

export function formatUtc(timestamp: string) {
    return utcTime.format(new Date(timestamp))
}
