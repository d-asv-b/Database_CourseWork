import { useState } from 'react'
import { skipToken, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useAuth } from '@/features/auth/session/useAuth'
import { ApiError } from '@/shared/api/error'
import { Button } from '@/shared/ui/button'
import { formatDecimal } from '@/shared/utils/decimal'
import { accountsKeys } from '../hooks/queries'
import type { Account } from '../types'

function message(error: unknown) {
    if (error instanceof ApiError) {
        if (error.status === 403) {
            return 'Недостаточно прав для операции.'
        }
        if (error.status === 409) {
            return 'Состояние заявок изменилось. Обновите счета и повторите операцию.'
        }
        if (error.status === 404) {
            return 'Счёт пользователя не найден.'
        }
    }

    return 'Изменение не подтверждено. Проверьте состояние счёта перед повтором.'
}

export function AccountList({ owner }: { owner: string }) {
    const { user, request } = useAuth()
    const client = useQueryClient()
    const [selected, setSelected] = useState<Account | null>(null)
    const query = useQuery({
        queryKey: ['admin-accounts', user?.id, owner],
        queryFn: request
            ? ({ signal }) => request('GET', '/accounts', { query: { user_id: owner }, signal })
            : skipToken,
        retry: false,
        gcTime: 0,
        refetchOnWindowFocus: false,
    })
    const change = useMutation({
        mutationFn: async (account: Account) => {
            if (!request) {
                throw new Error('Session closed')
            }

            return request('POST', '/admin/accounts/block', {
                body: { user_id: owner, account_id: account.id, blocked: !account.blocked },
            })
        },
        retry: false,
        onSettled: async () => {
            setSelected(null)
            await Promise.all([
                client.invalidateQueries({ queryKey: ['admin-accounts'] }),
                client.invalidateQueries({ queryKey: accountsKeys.all }),
                client.invalidateQueries({ queryKey: ['analytics'] }),
                client.invalidateQueries({ queryKey: ['orders'] }),
            ])
        },
    })

    if (query.isPending) {
        return <p role="status">Загружаем счета…</p>
    }
    if (query.isError) {
        return (
            <div role="alert">
                <p>
                    {query.error instanceof ApiError && query.error.status === 403
                        ? 'Нет доступа к счетам пользователя.'
                        : 'Не удалось загрузить счета.'}
                </p>
                <Button onClick={() => void query.refetch()}>Повторить</Button>
            </div>
        )
    }

    const manage = user?.roles.includes('ADMIN')
    const busy = change.isPending || query.isFetching

    return (
        <div className="space-y-3" aria-busy={busy}>
            <div className="flex flex-wrap items-center justify-between gap-2">
                <h3>Пользователь № {owner}</h3>
                <Button
                    variant="outline"
                    disabled={busy}
                    onClick={() => {
                        setSelected(null)
                        change.reset()
                        void query.refetch()
                    }}
                >
                    Обновить
                </Button>
            </div>
            {change.isError && <p role="alert">{message(change.error)}</p>}
            {change.isSuccess && (
                <p role="status">
                    Счёт № {change.variables.id}{' '}
                    {change.data.blocked ? 'заблокирован' : 'разблокирован'}.
                </p>
            )}
            {!query.data.length && <p>Открытых счетов по этому ID нет.</p>}
            {query.data.map((account) => (
                <article className="space-y-3 rounded-lg border bg-card p-4" key={account.id}>
                    <div className="flex flex-wrap items-center justify-between gap-2">
                        <h4 className="font-semibold">
                            {account.symbol} · Счёт № {account.id}
                        </h4>
                        <span
                            className={
                                account.blocked ? 'text-destructive' : 'text-muted-foreground'
                            }
                        >
                            {account.blocked ? 'Заблокирован' : 'Активен'}
                        </span>
                    </div>
                    <dl className="grid gap-3 sm:grid-cols-3">
                        {(
                            [
                                ['Баланс', account.balance],
                                ['В резерве', account.reserved],
                                ['Доступно', account.available],
                            ] as const
                        ).map(([label, amount]) => (
                            <div key={label}>
                                <dt className="text-sm text-muted-foreground">{label}</dt>
                                <dd className="font-mono wrap-anywhere">{formatDecimal(amount)}</dd>
                            </div>
                        ))}
                    </dl>
                    {manage &&
                        (selected?.id === account.id ? (
                            <div className="space-y-2 rounded-md border p-3">
                                <p>
                                    {selected.blocked
                                        ? 'Доступ к операциям восстановится. Отменённые заявки не восстановятся.'
                                        : 'Все открытые заявки пользователя на покупку и продажу этого актива будут отменены, резервы освободятся. Новые заявки, пополнения и выводы будут запрещены.'}
                                </p>
                                <div className="flex flex-wrap gap-2">
                                    <Button
                                        variant="outline"
                                        disabled={busy}
                                        onClick={() => setSelected(null)}
                                    >
                                        Отмена
                                    </Button>
                                    <Button
                                        variant={selected.blocked ? 'default' : 'destructive'}
                                        disabled={busy}
                                        onClick={() => change.mutate(selected)}
                                    >
                                        {selected.blocked
                                            ? 'Подтвердить разблокировку'
                                            : 'Подтвердить блокировку'}
                                    </Button>
                                </div>
                            </div>
                        ) : (
                            <Button
                                variant="outline"
                                disabled={busy}
                                onClick={() => {
                                    change.reset()
                                    setSelected(account)
                                }}
                            >
                                {account.blocked ? 'Разблокировать' : 'Заблокировать'}
                            </Button>
                        ))}
                </article>
            ))}
        </div>
    )
}
