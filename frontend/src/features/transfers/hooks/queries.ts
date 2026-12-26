import { skipToken, useInfiniteQuery } from '@tanstack/react-query'
import { useAuth } from '@/features/auth/session/useAuth'
import type { Transfer, TransferPage } from '../types'

export const transferKeys = {
    all: ['transfers'] as const,
    history: (owner: string | null) => [...transferKeys.all, 'history', owner] as const,
}

function nextCursor(
    page: TransferPage,
    _pages: TransferPage[],
    lastPageParam: string | undefined,
    pageParams: readonly (string | undefined)[],
): string | undefined {
    const cursor = page.next_before
    if (typeof cursor !== 'string') {
        return undefined
    }

    if (cursor === lastPageParam || pageParams.includes(cursor)) {
        return undefined
    }

    return cursor
}

function mergePages(pages: TransferPage[]): Transfer[] {
    const seen = new Set<string>()
    const items: Transfer[] = []
    for (const page of pages) {
        for (const item of page.items) {
            if (seen.has(item.id)) {
                continue
            }
            seen.add(item.id)
            items.push(item)
        }
    }

    return items
}

export function useTransferHistory() {
    const { request, user } = useAuth()
    const owner = user?.id ?? null
    const query = useInfiniteQuery({
        queryKey: transferKeys.history(owner),
        initialPageParam: undefined as string | undefined,
        queryFn:
            request && owner
                ? async ({ pageParam, signal }): Promise<TransferPage> => {
                      const page =
                          pageParam === undefined
                              ? await request('GET', '/transfers', { signal })
                              : await request('GET', '/transfers', {
                                    query: { before: pageParam },
                                    signal,
                                })
                      // Ответ старой страницы после инвалидации не должен попасть в кеш.
                      signal.throwIfAborted()
                      return page
                  }
                : skipToken,
        getNextPageParam: nextCursor,
    })

    return {
        ...query,
        items: query.data ? mergePages(query.data.pages) : [],
    }
}
