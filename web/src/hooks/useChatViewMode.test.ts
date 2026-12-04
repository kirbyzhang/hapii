import { act, renderHook } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { useChatViewMode } from './useChatViewMode'

const STORAGE_KEY = 'hapi-concise-chat-mode'

describe('useChatViewMode', () => {
    beforeEach(() => {
        window.localStorage.clear()
        const { result, unmount } = renderHook(() => useChatViewMode())
        act(() => result.current.setChatViewMode('full'))
        unmount()
    })

    it('persists the preference and removes it when restored to the default', () => {
        const { result } = renderHook(() => useChatViewMode())

        act(() => result.current.setChatViewMode('concise'))
        expect(result.current.chatViewMode).toBe('concise')
        expect(window.localStorage.getItem(STORAGE_KEY)).toBe('true')

        act(() => result.current.setChatViewMode('full'))
        expect(result.current.chatViewMode).toBe('full')
        expect(window.localStorage.getItem(STORAGE_KEY)).toBeNull()
    })

    it('persists verbose mode separately from concise mode', () => {
        const { result } = renderHook(() => useChatViewMode())

        act(() => result.current.setChatViewMode('verbose'))
        expect(result.current.chatViewMode).toBe('verbose')
        expect(window.localStorage.getItem(STORAGE_KEY)).toBe('verbose')

        act(() => result.current.setChatViewMode('concise'))
        expect(result.current.chatViewMode).toBe('concise')
        expect(window.localStorage.getItem(STORAGE_KEY)).toBe('true')
    })

    it('shares one value across hook instances in the same tab', () => {
        const header = renderHook(() => useChatViewMode())
        const thread = renderHook(() => useChatViewMode())

        act(() => header.result.current.setChatViewMode('concise'))

        expect(thread.result.current.chatViewMode).toBe('concise')
    })

    it.each([
        ['true', 'concise'],
        ['verbose', 'verbose'],
        ['false', 'full'],
        ['invalid', 'full'],
        [null, 'full'],
    ] as const)('follows storage changes from %s to %s', (raw, expected) => {
        const { result } = renderHook(() => useChatViewMode())

        act(() => {
            window.dispatchEvent(new StorageEvent('storage', { key: STORAGE_KEY, newValue: raw }))
        })

        expect(result.current.chatViewMode).toBe(expected)
    })

    it('returns to full view when another tab clears storage', () => {
        const { result } = renderHook(() => useChatViewMode())
        act(() => result.current.setChatViewMode('verbose'))
        window.localStorage.clear()
        act(() => window.dispatchEvent(new StorageEvent('storage', { key: null })))
        expect(result.current.chatViewMode).toBe('full')
    })

    it('refreshes changes made in another tab while no chat or settings page was mounted', () => {
        const first = renderHook(() => useChatViewMode())
        act(() => first.result.current.setChatViewMode('concise'))
        first.unmount()
        // No storage listener is mounted while the user is on the session list.
        window.localStorage.setItem(STORAGE_KEY, 'verbose')
        window.dispatchEvent(new StorageEvent('storage', { key: STORAGE_KEY, newValue: 'verbose' }))
        const second = renderHook(() => useChatViewMode())
        expect(second.result.current.chatViewMode).toBe('verbose')
    })

    it('keeps the in-memory mode across remounts when storage cannot be read', () => {
        const first = renderHook(() => useChatViewMode())
        act(() => first.result.current.setChatViewMode('verbose'))
        first.unmount()
        const read = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('Storage disabled') })
        try {
            const second = renderHook(() => useChatViewMode())
            expect(second.result.current.chatViewMode).toBe('verbose')
        } finally {
            read.mockRestore()
        }
    })

    it('keeps the in-memory mode when storage cannot be written', () => {
        const { result, unmount } = renderHook(() => useChatViewMode())
        const persist = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('Storage disabled') })
        try {
            act(() => result.current.setChatViewMode('verbose'))
            expect(result.current.chatViewMode).toBe('verbose')
            unmount()
            const second = renderHook(() => useChatViewMode())
            expect(second.result.current.chatViewMode).toBe('verbose')
        } finally {
            persist.mockRestore()
        }
    })
})
