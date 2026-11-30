import { useQuery } from '@tanstack/react-query'
import { getFlavorLabel } from '@hapi/protocol'
import type { ApiClient } from '@/api/client'
import type { PiModelSummary, PiModelsResponse } from '@/types/api'
import { queryKeys } from '@/lib/query-keys'
export function usePiModelsForMachine(args: {
    api: ApiClient | null
    machineId?: string | null
    flavor?: 'pi' | 'omp'
    enabled?: boolean
}): {
    availableModels: PiModelSummary[]
    currentModelId: string | null
    isLoading: boolean
    error: string | null
} {
    const { api, machineId, flavor = 'pi' } = args
    const enabled = Boolean(args.enabled && api && machineId)
    const label = getFlavorLabel(flavor)
    const key = flavor === 'omp' ? queryKeys.machineOmpModels : queryKeys.machinePiModels

    const query = useQuery({
        queryKey: key(machineId ?? 'unknown'),
        queryFn: async () => {
            if (!api || !machineId) {
                throw new Error(`${label} models target unavailable`)
            }
            return flavor === 'omp' ? await api.getMachineOmpModels(machineId) : await api.getMachinePiModels(machineId)
        },
        enabled,
        staleTime: 60_000,
        retry: false,
    })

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
    }
}
