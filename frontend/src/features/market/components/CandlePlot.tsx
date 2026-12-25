import { useEffect, useRef, useState } from 'react'
import {
    createChart,
    CandlestickSeries,
    HistogramSeries,
    ColorType,
    type UTCTimestamp,
} from 'lightweight-charts'
import { useTheme } from '@/shared/theme'
import { formatDecimal } from '@/shared/utils/decimal'
import {
    candleDirection,
    chartPrices,
    initialSpacing,
    rightOffset,
    shouldFitCandles,
    canUpdateLast,
    type Candle,
    type Interval,
} from '../candles'
import type { MarketPair } from '../types'

function timestamp(candle: Candle) {
    return (Date.parse(candle.start) / 1000) as UTCTimestamp
}

function createPlot(
    element: HTMLDivElement,
    tick: string,
    daily: boolean,
    select: (time: number | undefined) => void,
) {
    const chart = createChart(element, {
        autoSize: true,
        layout: { background: { type: ColorType.Solid, color: 'transparent' } },
        localization: { locale: 'ru-RU' },
        timeScale: {
            timeVisible: !daily,
            secondsVisible: false,
            rightOffset,
            barSpacing: initialSpacing,
            minBarSpacing: 2,
            maxBarSpacing: 30,
        },
    })

    const { convert, format } = chartPrices(tick)
    const prices = chart.addSeries(CandlestickSeries, {
        priceFormat: format,
        borderVisible: false,
    })
    prices.priceScale().applyOptions({ scaleMargins: { top: 0.08, bottom: 0.26 } })
    const volumes = chart.addSeries(HistogramSeries, {
        priceScaleId: 'volume',
        priceFormat: { type: 'volume' },
        lastValueVisible: false,
        priceLineVisible: false,
    })
    volumes.priceScale().applyOptions({ scaleMargins: { top: 0.8, bottom: 0 } })
    chart.subscribeCrosshairMove(({ time }) => select(typeof time === 'number' ? time : undefined))

    let lastTheme: string | undefined
    let previous: Candle[] = []
    const colors = { buy: '', sell: '', neutral: '' }

    function palette() {
        const style = getComputedStyle(element)
        const color = (name: string) => style.getPropertyValue(`--color-${name}`).trim()
        colors.buy = color('buy')
        colors.sell = color('sell')
        colors.neutral = color('muted-foreground')

        const line = { color: color('border') }
        chart.applyOptions({
            layout: { textColor: color('muted-foreground') },
            grid: { vertLines: line, horzLines: line },
            rightPriceScale: { borderColor: line.color },
            timeScale: { borderColor: line.color },
        })
    }

    function point(c: Candle) {
        const time = timestamp(c)
        const color = colors[candleDirection(c)]

        return {
            price: {
                time,
                open: convert(c.open),
                high: convert(c.high),
                low: convert(c.low),
                close: convert(c.close),
                color,
                wickColor: color,
            },
            volume: { time, value: Number(c.volume), color: `${color}80` },
        }
    }

    function update(items: Candle[], theme: string) {
        const repaint = lastTheme !== theme
        lastTheme = theme

        if (repaint) {
            palette()
        }

        const last = items.at(-1)
        const incremental = !repaint && last && canUpdateLast(previous, items)

        if (incremental) {
            const bar = point(last)
            prices.update(bar.price)
            volumes.update(bar.volume)
        } else {
            const bars = items.map(point)
            prices.setData(bars.map((bar) => bar.price))
            volumes.setData(bars.map((bar) => bar.volume))
        }

        const timeScale = chart.timeScale()
        if (shouldFitCandles(previous.length, items.length, timeScale.width())) {
            timeScale.fitContent()
        }

        previous = items
    }

    return { update, remove: () => chart.remove() }
}

interface PlotProps {
    candles: Candle[]
    pair: MarketPair
    interval: Interval
}

export default function CandlePlot({ candles, pair, interval }: PlotProps) {
    const { theme } = useTheme()
    const host = useRef<HTMLDivElement>(null)
    const plot = useRef<ReturnType<typeof createPlot> | null>(null)
    const [hover, setHover] = useState<number>()
    const tick = pair.market.tick_size
    const selected = candles.find((c) => timestamp(c) === hover) ?? candles.at(-1)

    useEffect(() => {
        if (!host.current) {
            return
        }
        const instance = createPlot(host.current, tick, interval === '1d', setHover)
        plot.current = instance
        return () => {
            instance.remove()
            plot.current = null
        }
    }, [tick, interval])

    useEffect(() => {
        plot.current?.update(candles, theme)
    }, [candles, theme, tick, interval])

    return (
        <>
            {selected && (
                <div
                    className="flex flex-wrap gap-x-3 px-3 py-1 font-mono text-xs wrap-anywhere"
                    aria-label="Значения свечи"
                >
                    {(['open', 'high', 'low', 'close', 'volume'] as const).map((field) => (
                        <span key={field}>
                            <span className="text-muted-foreground">
                                {field[0]?.toUpperCase()}{' '}
                            </span>
                            {formatDecimal(selected[field])}
                            {field === 'volume' ? ` ${pair.base}` : ''}
                        </span>
                    ))}
                </div>
            )}
            <div ref={host} className="relative min-h-0 min-w-0 flex-1" />
            <a
                className="self-end px-2 text-[10px] text-muted-foreground hover:underline"
                href="https://www.tradingview.com/"
                target="_blank"
                rel="noreferrer"
            >
                Lightweight Charts™ © 2026 TradingView, Inc.
            </a>
        </>
    )
}
