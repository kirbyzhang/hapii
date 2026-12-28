import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, renderHook, waitFor } from '@testing-library/react'
import type { PropsWithChildren } from 'react'
import { describe, expect, it, vi } from 'vitest'
import type { ApiClient } from '@/api/client'
import type { PiModelsResponse } from '@/types/api'
import { queryKeys } from '@/lib/query-keys'
import { usePiModels } from './usePiModels'

const oldCatalog: PiModelsResponse = {
    success: true,
    currentModelId: 'old-model',
    availableModels: [{ provider: 'CPA', modelId: 'old-model' }],
}
const newCatalog: PiModelsResponse = {
    ...oldCatalog,
    availableModels: [...oldCatalog.availableModels!, { provider: 'CPA', modelId: 'new-model' }],
}

function setup() {
    const queryClient = new QueryClient()
    const wrapper = ({ children }: PropsWithChildren) => (
        <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    )
    return { queryClient, wrapper }
}

function pendingResult() {
    let complete!: (result: PiModelsResponse) => void
    const promise = new Promise<PiModelsResponse>((resolve) => { complete = resolve })
    return { promise, complete }
}

describe('usePiModels refresh', () => {
    it('coalesces repeated clicks and rejects a late read of the previous catalog', async () => {
        const { queryClient, wrapper } = setup()
        const staleRead = pendingResult()
        const refresh = pendingResult()
        const getSessionOmpModels = vi.fn(() => staleRead.promise)
        const refreshSessionOmpModels = vi.fn(() => refresh.promise)
        const api = { getSessionOmpModels, refreshSessionOmpModels } as unknown as ApiClient
        const { result, unmount } = renderHook(() => usePiModels({
            api, sessionId: 'test-session', flavor: 'omp', enabled: true,
        }), { wrapper })
        try {
            await waitFor(() => expect(getSessionOmpModels).toHaveBeenCalledTimes(1))
            act(() => {
                result.current.refreshModels()
                result.current.refreshModels()
            })
            await waitFor(() => expect(result.current.isRefreshing).toBe(true))
            expect(refreshSessionOmpModels).toHaveBeenCalledTimes(1)
            await act(async () => { refresh.complete(newCatalog) })
            await waitFor(() => expect(result.current.availableModels).toEqual(newCatalog.availableModels))
            await act(async () => { staleRead.complete(oldCatalog) })
            expect(result.current.availableModels).toEqual(newCatalog.availableModels)
            expect(result.current.currentModelId).toBe(oldCatalog.currentModelId)
        } finally {
            unmount()
            queryClient.clear()
        }
    })

    it('keeps an in-flight refresh scoped to the session that requested it', async () => {
        const { queryClient, wrapper } = setup()
        const refresh = pendingResult()
        const getSessionOmpModels = vi.fn(async () => oldCatalog)
        const refreshSessionOmpModels = vi.fn(() => refresh.promise)
        const api = { getSessionOmpModels, refreshSessionOmpModels } as unknown as ApiClient
        const { result, rerender, unmount } = renderHook((sessionId: string) => usePiModels({
            api, sessionId, flavor: 'omp', enabled: true,
        }), { wrapper, initialProps: 'first-session' })
        try {
            await waitFor(() => expect(result.current.availableModels).toEqual(oldCatalog.availableModels))
            act(() => { result.current.refreshModels() })
            await waitFor(() => expect(result.current.isRefreshing).toBe(true))
            rerender('second-session')
            expect(result.current.isRefreshing).toBe(false)
            await waitFor(() => expect(result.current.availableModels).toEqual(oldCatalog.availableModels))
            await act(async () => { refresh.complete(newCatalog) })
            await waitFor(() => expect(queryClient.getQueryData(queryKeys.sessionOmpModels('first-session')))
                .toEqual(newCatalog))
            expect(result.current.availableModels).toEqual(oldCatalog.availableModels)
            expect(refreshSessionOmpModels).toHaveBeenCalledExactlyOnceWith('first-session')
        } finally {
            unmount()
            queryClient.clear()
        }
    })

    it('does not request a refresh for a Pi session or an inactive Oh My Pi session', () => {
        const { queryClient, wrapper } = setup()
        const refreshSessionOmpModels = vi.fn()
        const callPiEndpoint = vi.fn(async () => oldCatalog)
        const api = { callPiEndpoint, refreshSessionOmpModels } as unknown as ApiClient
        const { result, rerender, unmount } = renderHook((flavor: 'pi' | 'omp') => usePiModels({
            api, sessionId: 'test-session', flavor, enabled: flavor === 'pi',
        }), { wrapper, initialProps: 'pi' as 'pi' | 'omp' })
        try {
            act(() => { result.current.refreshModels() })
            rerender('omp')
            act(() => { result.current.refreshModels() })
            expect(refreshSessionOmpModels).not.toHaveBeenCalled()
        } finally {
            unmount()
            queryClient.clear()
        }
    })
})
