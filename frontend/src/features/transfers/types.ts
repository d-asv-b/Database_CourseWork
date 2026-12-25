import type { operations } from '@/shared/api/generated'

export type TransferBody =
    operations['createTransfer']['requestBody']['content']['application/json']
export type TransferMode = TransferBody['direction']
