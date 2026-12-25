import type { ReactNode } from 'react'
import { useMediaQuery } from '@/shared/hooks/useMediaQuery'
import { DesktopLayout } from './DesktopLayout'
import { MobileLayout } from './MobileLayout'

export interface TradeLayoutProps {
    chart: ReactNode
    book: ReactNode
    trades: ReactNode
    form: ReactNode
    orders: ReactNode
}

export default function TradeLayout(props: TradeLayoutProps) {
    const desktop = useMediaQuery('(min-width: 80rem)')

    return desktop ? <DesktopLayout {...props} /> : <MobileLayout {...props} />
}
