import { describe, expect, it, vi } from 'vitest'
import { createQueryClient } from '@/lib/query-client'
import { queryKeys } from '@/lib/query-keys'
import {
    mergeSessionDetailIfActiveUnchanged,
    refreshSessionDetailPreservingActive,
} from './session-detail-optimistic'

describe('mergeSessionDetailIfActiveUnchanged', () => {
    it('keeps a newer inactive SSE transition over a late active response', () => {
        const current = {
            session: { id: 'session-reopened', active: false, title: 'sse-inactive' },
        }
        const response = {
            session: { id: 'session-reopened', active: true, title: 'stale-active' },
        }
        expect(mergeSessionDetailIfActiveUnchanged(current, response)).toBe(current)
    })

    it('applies the response when active still matches', () => {
        const current = {
            session: { id: 'session-reopened', active: true, title: 'seeded' },
        }
        const response = {
            session: { id: 'session-reopened', active: true, title: 'fresh' },
        }
        expect(mergeSessionDetailIfActiveUnchanged(current, response)).toEqual(response)
    })
})

describe('refreshSessionDetailPreservingActive', () => {
    it('does not undo later input when a background refresh agrees on presence', async () => {
        const client = createQueryClient()
        const key = queryKeys.session('same')
        const session = { id: 'same', active: true, lastUserMessageAt: 500 }
        client.setQueryData(key, { session })
        const pending = refreshSessionDetailPreservingActive(client, session.id, async () => ({ session }))
        client.setQueryData(key, { session: { ...session, lastUserMessageAt: 2_000 } })
        await pending
        expect(client.getQueryData(key)).toMatchObject({ session: { lastUserMessageAt: 2_000 } })
    })

    it('does not resurrect active after the cache went inactive mid-flight', async () => {
        const queryClient = createQueryClient()
        const resolvedSessionId = 'session-reopened'
        queryClient.setQueryData(queryKeys.session(resolvedSessionId), {
            session: { id: resolvedSessionId, active: true, title: 'seeded' },
        })

        let release!: () => void
        const gate = new Promise<void>((resolve) => {
            release = resolve
        })
        const fetchDetail = vi.fn(async () => {
            await gate
            return {
                session: { id: resolvedSessionId, active: true, title: 'late' },
            }
        })

        const refresh = refreshSessionDetailPreservingActive(
            queryClient,
            resolvedSessionId,
            fetchDetail,
        )
        queryClient.setQueryData(queryKeys.session(resolvedSessionId), {
            session: { id: resolvedSessionId, active: false, title: 'sse-inactive' },
        })
        release()
        await refresh

        expect(queryClient.getQueryData(queryKeys.session(resolvedSessionId))).toEqual({
            session: { id: resolvedSessionId, active: false, title: 'sse-inactive' },
        })
    })
})
