import type { components, operations } from '@/shared/api/generated'

export type Transfer = components['schemas']['Transfer']
export type TransferPage =
    operations['listTransfers']['responses']['200']['content']['application/json']
export type TransferBody =
    operations['createTransfer']['requestBody']['content']['application/json']
export type TransferMode = TransferBody['direction']
