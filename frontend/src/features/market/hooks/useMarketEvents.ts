import { useEffect } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { accountsKeys } from '@/features/accounts/hooks/queries'
import { useAuth } from '@/features/auth/session/useAuth'
import { ordersKeys } from '@/features/orders/hooks/queries'
import { apiBaseUrl } from '@/shared/config/env'
import { marketKeys } from './queries'

const minRetry = 1000
const maxRetry = 30_000

export function useMarketEvents(marketId: string) {
    const { getAccessToken } = useAuth()
    const cache = useQueryClient()

    useEffect(() => {
        if (!getAccessToken || import.meta.env.VITE_WS_ENABLED === 'false') {
            return
        }

        const url = new URL(`${apiBaseUrl}/events`, window.location.origin)
        url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:'

        let socket: WebSocket | undefined
        let retry: number | undefined
        let delay = minRetry
        let disposed = false

        function scheduleReconnect() {
            retry = window.setTimeout(connect, delay)
            delay = Math.min(delay * 2, maxRetry)
        }

        function connect() {
            const token = getAccessToken?.()
            if (!token || disposed) {
                return
            }

            let current: WebSocket
            try {
                current = new WebSocket(url)
            } catch {
                scheduleReconnect()
                return
            }

            socket = current
            current.onopen = () => {
                current.send(`${marketId} ${token}`)
            }
            current.onmessage = ({ data }) => {
                if (disposed || current !== socket || typeof data !== 'string') {
                    return
                }
                const [kind, ack] = data.split(' ')
                const marketChanged = kind === 'ready' || kind === 'market' || kind === 'both'
                const privateChanged = kind === 'ready' || kind === 'private' || kind === 'both'
                if (!ack || (!marketChanged && !privateChanged)) {
                    current.close()
                    return
                }

                const keys = []
                if (marketChanged) {
                    keys.push(
                        marketKeys.orderBook(marketId),
                        marketKeys.recentTrades(marketId),
                        marketKeys.marketCandles(marketId),
                    )
                }
                if (privateChanged) {
                    keys.push(ordersKeys.all, accountsKeys.all)
                }

                // После reconnect перечитываем REST, даже если за время разрыва не пришло событий.
                void Promise.allSettled(
                    keys.map((queryKey) => cache.invalidateQueries({ queryKey })),
                ).then(() => {
                    if (!disposed && current === socket && current.readyState === WebSocket.OPEN) {
                        current.send(ack)
                        delay = minRetry
                    }
                })
            }
            current.onclose = () => {
                if (!disposed && current === socket) {
                    scheduleReconnect()
                }
            }
        }

        connect()
        return () => {
            disposed = true
            window.clearTimeout(retry)
            socket?.close()
        }
    }, [cache, getAccessToken, marketId])
}
