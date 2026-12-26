import type { Asset } from '@/features/assets/types'
import { useMediaQuery } from '@/shared/hooks/useMediaQuery'
import { Button } from '@/shared/ui/button'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/shared/ui/table'
import { ASSET_FORM_ID } from './AssetForm'

export interface AssetListProps {
    assets: Asset[]
    editingId: string | null
    pending: boolean
    onEdit: (asset: Asset, trigger: HTMLElement) => void
}

interface EditActionProps {
    asset: Asset
    expanded: boolean
    pending: boolean
    onEdit: AssetListProps['onEdit']
}

function EditAction({ asset, expanded, pending, onEdit }: EditActionProps) {
    return (
        <Button
            size="sm"
            variant="outline"
            disabled={pending}
            aria-label={`Изменить ${asset.symbol}`}
            aria-expanded={expanded}
            aria-controls={expanded ? ASSET_FORM_ID : undefined}
            onClick={(event) => onEdit(asset, event.currentTarget)}
        >
            Изменить
        </Button>
    )
}

const actionCellClass =
    'sticky right-0 z-10 bg-background pl-3 shadow-[-8px_0_8px_-8px_rgba(0,0,0,0.35)]'

function AssetsTable({ assets, editingId, pending, onEdit }: AssetListProps) {
    return (
        <Table aria-label="Справочник активов" className="text-sm">
            <TableHeader>
                <TableRow className="hover:bg-transparent">
                    <TableHead>Символ</TableHead>
                    <TableHead>Название</TableHead>
                    <TableHead className="text-right">Точность</TableHead>
                    <TableHead className={actionCellClass}>
                        <span className="sr-only">Действия</span>
                    </TableHead>
                </TableRow>
            </TableHeader>
            <TableBody>
                {assets.map((asset) => (
                    <TableRow key={asset.id}>
                        <TableCell className="font-medium">{asset.symbol}</TableCell>
                        <TableCell className="wrap-anywhere whitespace-normal">
                            {asset.name}
                        </TableCell>
                        <TableCell className="text-right font-mono whitespace-nowrap">
                            {asset.decimals}
                        </TableCell>
                        <TableCell className={actionCellClass}>
                            <EditAction
                                asset={asset}
                                expanded={editingId === asset.id}
                                pending={pending}
                                onEdit={onEdit}
                            />
                        </TableCell>
                    </TableRow>
                ))}
            </TableBody>
        </Table>
    )
}

function AssetRow({ label, value }: { label: string; value: string }) {
    return (
        <div className="flex justify-between gap-2">
            <dt className="shrink-0 text-muted-foreground">{label}</dt>
            <dd className="text-right wrap-anywhere">{value}</dd>
        </div>
    )
}

function AssetsCards({ assets, editingId, pending, onEdit }: AssetListProps) {
    return (
        <ul aria-label="Справочник активов" className="space-y-3">
            {assets.map((asset) => (
                <li key={asset.id} className="rounded-md border bg-card p-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                        <h3 className="font-medium">{asset.symbol}</h3>
                        <EditAction
                            asset={asset}
                            expanded={editingId === asset.id}
                            pending={pending}
                            onEdit={onEdit}
                        />
                    </div>
                    <dl className="mt-2 space-y-1 text-sm">
                        <AssetRow label="Название" value={asset.name} />
                        <AssetRow label="Точность" value={String(asset.decimals)} />
                    </dl>
                </li>
            ))}
        </ul>
    )
}

export function AssetList(props: AssetListProps) {
    const desktop = useMediaQuery('(min-width: 48rem)')

    if (desktop) {
        return <AssetsTable {...props} />
    }

    return <AssetsCards {...props} />
}
