import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useCallback } from 'react'
import { getFlavorLabel } from '@hapi/protocol'
import { apiErrorMessage, type ApiClient } from '@/api/client'
import type { PiModelSummary, PiModelsResponse } from '@/types/api'
import { queryKeys } from '@/lib/query-keys'

function ompRefreshKey(sessionId: string) {
    return [...queryKeys.sessionOmpModels(sessionId), 'refresh'] as const
}

export function usePiModels(args: {
    api: ApiClient | null
    sessionId?: string | null
    flavor?: 'pi' | 'omp'
    enabled?: boolean
}): {
    availableModels: PiModelSummary[]
    currentModelId: string | null
    isLoading: boolean
    error: string | null
    refreshModels: () => void
    isRefreshing: boolean
    refreshError: string | null
} {
    const { api, sessionId, flavor = 'pi' } = args
    const enabled = Boolean(args.enabled && api && sessionId)
    const label = getFlavorLabel(flavor)
    const queryKey = (flavor === 'omp' ? queryKeys.sessionOmpModels : queryKeys.sessionPiModels)(sessionId ?? 'unknown')
    const queryClient = useQueryClient()

    const query = useQuery({
        queryKey,
        queryFn: async () => {
            if (!api) {
                throw new Error('API unavailable')
            }
            if (!sessionId) {
                throw new Error(`${label} models target unavailable`)
            }
            return flavor === 'omp'
                ? await api.getSessionOmpModels(sessionId)
                : await api.callPiEndpoint<PiModelsResponse>(sessionId, 'models')
        },
        enabled,
        staleTime: 60_000,
        retry: false,
    })

    const refresh = useMutation({
        mutationKey: ompRefreshKey(sessionId ?? 'unknown'),
        mutationFn: async (target: { api: ApiClient; sessionId: string }) => {
            const filters = { queryKey: queryKeys.sessionOmpModels(target.sessionId), exact: true }
            const cache = queryClient.getQueryCache()
            const originalQuery = cache.find(filters)
            const result = await target.api.refreshSessionOmpModels(target.sessionId)
            if (!result.success || !result.availableModels?.length) {
                throw new Error(result.error ?? 'Failed to refresh Oh My Pi models')
            }
            // Cancel older reads before replacing the catalog. A removed query
            // (for example after switching hubs) must not be recreated here.
            if (originalQuery && cache.find(filters) === originalQuery) {
                await queryClient.cancelQueries(filters)
                if (cache.find(filters) === originalQuery) {
                    queryClient.setQueryData<PiModelsResponse>(filters.queryKey, result)
                }
            }
        },
        retry: false,
    })
    const refreshMatchesSession = enabled && flavor === 'omp'
        && refresh.variables?.api === api && refresh.variables?.sessionId === sessionId
    const { mutate } = refresh
    const refreshModels = useCallback(() => {
        if (!enabled || flavor !== 'omp' || !api || !sessionId) return
        if (queryClient.isMutating({ mutationKey: ompRefreshKey(sessionId), exact: true }) > 0) return
        mutate({ api, sessionId })
    }, [api, enabled, flavor, mutate, queryClient, sessionId])

    return {
        availableModels: query.data?.availableModels ?? [],
        currentModelId: query.data?.currentModelId ?? null,
        isLoading: query.isLoading,
        error: query.data?.success === false
            ? (query.data.error ?? `Failed to load ${label} models`)
            : query.error instanceof Error
                ? query.error.message
                : query.error
                    ? `Failed to load ${label} models`
                    : null,
        refreshModels,
        isRefreshing: refreshMatchesSession && refresh.isPending,
        refreshError: refreshMatchesSession && refresh.isError
            ? apiErrorMessage(refresh.error, 'Failed to refresh Oh My Pi models')
            : null,
    }
}
