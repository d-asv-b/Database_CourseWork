// @vitest-environment jsdom
import { cleanup, fireEvent, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { components } from '@/shared/api/generated'
import type { MarketPair } from '../types'
import { OrderBook } from './OrderBook'

type Geometry = { scrollHeight: number; clientHeight: number; scrollTop: number }
type FakeObserver = {
    callback: ResizeObserverCallback
    targets: Set<Element>
    disconnected: boolean
}

const DEFAULT_ASKS_GEOMETRY: Geometry = { scrollHeight: 500, clientHeight: 100, scrollTop: 0 }
let geometries = new WeakMap<Element, Geometry>()
let observers: FakeObserver[] = []

function defaultGeometry(element: Element): Geometry {
    if (element.querySelector('ul[aria-label="Продажа"]')) {
        return { ...DEFAULT_ASKS_GEOMETRY }
    }

    return { scrollHeight: 0, clientHeight: 0, scrollTop: 0 }
}

function geometryOf(element: Element): Geometry {
    let geometry = geometries.get(element)
    if (!geometry) {
        geometry = defaultGeometry(element)
        geometries.set(element, geometry)
    }

    return geometry
}

function setGeometry(element: Element, patch: Partial<Geometry>) {
    geometries.set(element, { ...geometryOf(element), ...patch })
}

function triggerResize(target?: Element) {
    for (const observer of observers) {
        if (observer.disconnected) {
            continue
        }
        if (target && !observer.targets.has(target)) {
            continue
        }
        observer.callback([], {} as ResizeObserver)
    }
}

const originalDescriptors = new Map(
    ['scrollHeight', 'clientHeight', 'scrollTop'].map((property) => [
        property,
        Object.getOwnPropertyDescriptor(HTMLElement.prototype, property),
    ]),
)

function makePair(id = '10'): MarketPair {
    return {
        market: {
            id,
            base_asset_id: '1',
            quote_asset_id: '2',
            status: 'ACTIVE',
            tick_size: '0.01',
            quantity_step: '0.001',
            min_quantity: '0.001',
        },
        base: 'BTC',
        quote: 'USDT',
        baseName: 'Bitcoin',
        quoteName: 'Tether',
        quoteDecimals: 2,
    }
}

function makeBook(count = 20, quantity = '1'): components['schemas']['OrderBook'] {
    return {
        market_id: '10',
        asks: Array.from({ length: count }, (_, index) => ({
            price: String(101 + index),
            quantity,
        })),
        bids: Array.from({ length: count }, (_, index) => ({
            price: String(99 - index),
            quantity,
        })),
        spread: '2',
        last_price: '100',
        best_bid: '99',
        best_ask: '101',
    }
}

function renderBook(data = makeBook(), pair = makePair()) {
    const result = render(
        <OrderBook pair={pair} data={data} isPending={false} isError={false} onPrice={vi.fn()} />,
    )
    return { ...result, scroller: askScroller(result.container) }
}

function askScroller(container: HTMLElement): HTMLElement {
    const list = container.querySelector('ul[aria-label="Продажа"]')
    const scroller = list?.parentElement
    if (!scroller) {
        throw new Error('Нет прокрутки продаж')
    }

    return scroller
}

function scrollTo(scroller: HTMLElement, top: number) {
    scroller.scrollTop = top
    fireEvent.scroll(scroller)
}

beforeEach(() => {
    geometries = new WeakMap()
    observers = []
    Object.defineProperties(HTMLElement.prototype, {
        scrollHeight: {
            configurable: true,
            get() {
                return geometryOf(this).scrollHeight
            },
        },
        clientHeight: {
            configurable: true,
            get() {
                return geometryOf(this).clientHeight
            },
        },
        scrollTop: {
            configurable: true,
            get() {
                return geometryOf(this).scrollTop
            },
            set(value: number) {
                const geometry = geometryOf(this)
                const max = Math.max(0, geometry.scrollHeight - geometry.clientHeight)
                geometry.scrollTop = Math.min(Math.max(0, Number(value)), max)
            },
        },
    })
    vi.stubGlobal(
        'ResizeObserver',
        class {
            private readonly record: FakeObserver

            constructor(callback: ResizeObserverCallback) {
                this.record = { callback, targets: new Set(), disconnected: false }
                observers.push(this.record)
            }

            observe(target: Element) {
                this.record.targets.add(target)
            }

            unobserve(target: Element) {
                this.record.targets.delete(target)
            }

            disconnect() {
                this.record.disconnected = true
                this.record.targets.clear()
            }
        },
    )
})

afterEach(() => {
    cleanup()
    vi.unstubAllGlobals()
    geometries = new WeakMap()
    for (const [property, descriptor] of originalDescriptors) {
        if (descriptor) {
            Object.defineProperty(HTMLElement.prototype, property, descriptor)
        } else {
            Reflect.deleteProperty(HTMLElement.prototype, property)
        }
    }
})

describe('OrderBook', () => {
    it('pins asks to the spread on initial load', () => {
        const { scroller } = renderBook()

        expect(scroller.scrollTop).toBe(400)
    })

    it('keeps asks at the spread when polling returns updated levels', () => {
        const { rerender, container, scroller } = renderBook()
        expect(scroller.scrollTop).toBe(400)

        rerender(
            <OrderBook
                pair={makePair()}
                data={makeBook(20, '2')}
                isPending={false}
                isError={false}
                onPrice={vi.fn()}
            />,
        )

        expect(askScroller(container).scrollTop).toBe(400)
    })

    it('treats being within one pixel of the spread as following', () => {
        const { rerender, container, scroller } = renderBook()
        scrollTo(scroller, 399)
        setGeometry(scroller, { scrollHeight: 600 })

        rerender(
            <OrderBook
                pair={makePair()}
                data={makeBook(20, '2')}
                isPending={false}
                isError={false}
                onPrice={vi.fn()}
            />,
        )

        expect(askScroller(container).scrollTop).toBe(500)
    })

    it('preserves a manual scroll position when polling updates levels', () => {
        const { rerender, container, scroller } = renderBook()
        scrollTo(scroller, 120)

        rerender(
            <OrderBook
                pair={makePair()}
                data={makeBook(20, '2')}
                isPending={false}
                isError={false}
                onPrice={vi.fn()}
            />,
        )

        expect(askScroller(container).scrollTop).toBe(120)
    })

    it('preserves a manual scroll position across ResizeObserver callbacks', () => {
        const { scroller } = renderBook()
        scrollTo(scroller, 120)
        setGeometry(scroller, { clientHeight: 80 })

        triggerResize(scroller)

        expect(scroller.scrollTop).toBe(120)
    })

    it('restores spread tracking after scrolling back to the bottom edge', () => {
        const { rerender, container, scroller } = renderBook()
        scrollTo(scroller, 120)
        rerender(
            <OrderBook
                pair={makePair()}
                data={makeBook(20, '2')}
                isPending={false}
                isError={false}
                onPrice={vi.fn()}
            />,
        )
        expect(scroller.scrollTop).toBe(120)

        scrollTo(scroller, 400)
        setGeometry(scroller, { scrollHeight: 600 })
        rerender(
            <OrderBook
                pair={makePair()}
                data={makeBook(20, '3')}
                isPending={false}
                isError={false}
                onPrice={vi.fn()}
            />,
        )
        expect(askScroller(container).scrollTop).toBe(500)

        setGeometry(scroller, { clientHeight: 80 })
        triggerResize(scroller)
        expect(scroller.scrollTop).toBe(520)
    })

    it('pins asks to the spread after switching the market', () => {
        const { rerender, container, scroller } = renderBook(makeBook(20), makePair('10'))
        scrollTo(scroller, 120)

        rerender(
            <OrderBook
                pair={makePair('20')}
                data={{ ...makeBook(20, '2'), market_id: '20' }}
                isPending={false}
                isError={false}
                onPrice={vi.fn()}
            />,
        )

        const nextScroller = askScroller(container)
        expect(nextScroller).not.toBe(scroller)
        expect(nextScroller.scrollTop).toBe(400)
    })
})
