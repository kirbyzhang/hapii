import { useQuery, useQueryClient } from '@tanstack/react-query'
import { compareSessionSummaries } from '@hapi/protocol'
import type { ApiClient } from '@/api/client'
import type { SessionsResponse, SessionSummary } from '@/types/api'
import { queryKeys } from '@/lib/query-keys'
import { mergeSessionSummarySnapshot } from '@/lib/sessionSnapshot'
import { applySessionMembership, readSessionList } from '@/lib/sessionListRead'
import { reconcileAttachedJobsFromCache } from './reconcileAttachedJobs'

export type UseSessionsOptions = {
    enabled?: boolean
}

export function useSessions(api: ApiClient | null, options: UseSessionsOptions = {}): {
    sessions: SessionSummary[]
    isLoading: boolean
    error: string | null
    refetch: () => Promise<unknown>
} {
    const queryClient = useQueryClient()
    const query = useQuery({
        queryKey: queryKeys.sessions,
        queryFn: async () => {
            if (!api) {
                throw new Error('API unavailable')
            }
            const { response, events } = await readSessionList(queryClient, () => api.getSessions())
            const current = queryClient.getQueryData<SessionsResponse>(queryKeys.sessions)
            const cached = new Map(current?.sessions.map(s => [s.id, s]))
            let needsRefetch = false
            const reconcile = (prior: SessionSummary | undefined, incoming: SessionSummary) => {
                const merged = mergeSessionSummarySnapshot(prior, incoming)
                needsRefetch ||= merged.needsRefetch
                return merged.summary
            }
            const fetched = response.sessions.map(session => reconcile(cached.get(session.id), session))
            const sessions = applySessionMembership(queryClient, fetched, cached, events, reconcile)
            sessions.sort(compareSessionSummaries)
            if (needsRefetch) {
                // Let this GET settle before recovering a crossed SSE/REST snapshot.
                setTimeout(() => { void queryClient.invalidateQueries({ queryKey: queryKeys.sessions }) }, 0)
            }
            return reconcileAttachedJobsFromCache({ ...response, sessions }, current)
        },
        enabled: Boolean(api) && (options.enabled ?? true),
    })

    return {
        sessions: query.data?.sessions ?? [],
        isLoading: query.isLoading,
        error: query.error instanceof Error ? query.error.message : query.error ? 'Failed to load sessions' : null,
        refetch: query.refetch,
    }
}
