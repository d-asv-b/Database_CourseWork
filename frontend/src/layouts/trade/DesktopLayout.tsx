import { useRef, useState } from 'react'
import { useGroupRef, usePanelRef } from 'react-resizable-panels'
import {
    ResizablePanelGroup as Group,
    ResizablePanel as Panel,
    ResizableHandle as Handle,
} from '@/shared/ui/resizable'
import { OrdersPanel } from './OrdersPanel'
import type { TradeLayoutProps } from './TradeLayout'
import { defaults, readSizes, saveSizes } from './tradeSizes'

export function DesktopLayout({ chart, book, trades, form, orders }: TradeLayoutProps) {
    const [initial] = useState(readSizes)
    const rows = useGroupRef()
    const columns = useGroupRef()
    const feed = useGroupRef()
    const ordersRef = usePanelRef()
    const [collapsed, setCollapsed] = useState(initial.ordersCollapsed)
    const expandedRows = useRef(initial.rows)
    const [initialRows] = useState(() =>
        initial.ordersCollapsed ? { workspace: 100, orders: 0 } : initial.rows,
    )

    function reset() {
        rows.current?.setLayout(defaults.rows)
        columns.current?.setLayout(defaults.columns)
        feed.current?.setLayout(defaults.feed)
    }

    function toggle() {
        if (collapsed) {
            rows.current?.setLayout(expandedRows.current)
        } else {
            ordersRef.current?.collapse()
        }
    }

    return (
        <div className="min-h-[440px] flex-1">
            <Group
                orientation="vertical"
                groupRef={rows}
                defaultLayout={initialRows}
                onLayoutChanged={(layout, { requestedLayout }) => {
                    const isCollapsed = ordersRef.current?.isCollapsed() ?? false
                    setCollapsed(isCollapsed)

                    if (!isCollapsed) {
                        expandedRows.current = requestedLayout ?? layout
                    }

                    saveSizes({ rows: expandedRows.current, ordersCollapsed: isCollapsed })
                }}
            >
                <Panel id="workspace" minSize="300px">
                    <Group
                        orientation="horizontal"
                        groupRef={columns}
                        defaultLayout={initial.columns}
                        onLayoutChanged={(layout, { requestedLayout }) =>
                            saveSizes({ columns: requestedLayout ?? layout })
                        }
                    >
                        <Panel id="chart" minSize="920px">
                            {chart}
                        </Panel>
                        <Handle
                            aria-label="Ширина графика"
                            disableDoubleClick
                            onDoubleClick={() => columns.current?.setLayout(defaults.columns)}
                        />
                        <Panel id="market" minSize="240px">
                            <Group
                                orientation="vertical"
                                groupRef={feed}
                                defaultLayout={initial.feed}
                                onLayoutChanged={(layout, { requestedLayout }) =>
                                    saveSizes({ feed: requestedLayout ?? layout })
                                }
                            >
                                <Panel id="book" minSize="176px">
                                    {book}
                                </Panel>
                                <Handle
                                    aria-label="Высота стакана"
                                    disableDoubleClick
                                    onDoubleClick={() => feed.current?.setLayout(defaults.feed)}
                                />
                                <Panel id="trades" minSize="112px">
                                    {trades}
                                </Panel>
                            </Group>
                        </Panel>
                        <Handle
                            aria-label="Ширина формы заявки"
                            disableDoubleClick
                            onDoubleClick={() => columns.current?.setLayout(defaults.columns)}
                        />
                        <Panel id="form" minSize="264px">
                            {form}
                        </Panel>
                    </Group>
                </Panel>
                <Handle
                    aria-label="Высота ордеров"
                    disableDoubleClick
                    onDoubleClick={() => rows.current?.setLayout(defaults.rows)}
                />
                <Panel
                    id="orders"
                    panelRef={ordersRef}
                    minSize="120px"
                    collapsible
                    collapsedSize="44px"
                >
                    <OrdersPanel collapsed={collapsed} reset={reset} toggle={toggle}>
                        {orders}
                    </OrdersPanel>
                </Panel>
            </Group>
        </div>
    )
}
