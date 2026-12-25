import type { operations } from '@/shared/api/generated'

type AccountsResponse = operations['listAccounts']['responses'][200]['content']['application/json']

export type Account = AccountsResponse[number]
