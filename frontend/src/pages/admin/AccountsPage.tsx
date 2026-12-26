import { useState } from 'react'
import { AccountList } from '@/features/accounts/components/AccountList'
import { Button } from '@/shared/ui/button'
import { Input } from '@/shared/ui/input'

export function AccountsPage() {
    const [value, setValue] = useState('')
    const [owner, setOwner] = useState('')
    const [error, setError] = useState(false)

    function search() {
        const id = value.trim()
        const valid = /^[1-9]\d{0,18}$/.test(id) && BigInt(id) <= 9223372036854775807n

        setError(!valid)
        setOwner(valid ? id : '')
    }

    return (
        <section className="min-w-0 space-y-4">
            <h2 className="text-xl font-semibold">Счета пользователей</h2>
            <form
                className="flex flex-wrap items-end gap-2"
                onSubmit={(e) => {
                    e.preventDefault()
                    search()
                }}
            >
                <label className="min-w-0 text-sm">
                    ID пользователя
                    <Input
                        inputMode="numeric"
                        value={value}
                        aria-invalid={error}
                        onChange={(e) => {
                            setValue(e.target.value)
                            setOwner('')
                            setError(false)
                        }}
                    />
                </label>
                <Button type="submit" disabled={Boolean(owner)}>
                    Показать счета
                </Button>
            </form>
            {error && (
                <p role="alert">Введите положительный ID пользователя до 9223372036854775807.</p>
            )}
            {owner && <AccountList key={owner} owner={owner} />}
        </section>
    )
}
