import { useCallback, useSyncExternalStore } from 'react'

export type ChatViewMode = 'full' | 'concise' | 'verbose'

export const DEFAULT_CHAT_VIEW_MODE: ChatViewMode = 'full'

export const CHAT_VIEW_MODES = ['full', 'concise', 'verbose'] as const

// Extend the existing preference: true = concise, verbose = include progress,
// absent/false = full. Existing concise selections keep their meaning.
const CHAT_VIEW_MODE_STORAGE_KEY = 'hapi-concise-chat-mode'

function isBrowser(): boolean {
    return typeof window !== 'undefined' && typeof document !== 'undefined'
}

function safeGetItem(): string | null | undefined {
    if (!isBrowser()) return undefined
    try {
        return localStorage.getItem(CHAT_VIEW_MODE_STORAGE_KEY)
    } catch {
        return undefined
    }
}

function persistPreference(value: ChatViewMode): void {
    if (!isBrowser()) return
    try {
        const raw = value === DEFAULT_CHAT_VIEW_MODE ? null : value === 'concise' ? 'true' : value
        if (raw === null) {
            localStorage.removeItem(CHAT_VIEW_MODE_STORAGE_KEY)
        } else {
            localStorage.setItem(CHAT_VIEW_MODE_STORAGE_KEY, raw)
        }
        lastStorageValue = raw
    } catch {
        // Keep the in-memory value when storage is unavailable.
    }
}

function parseChatViewMode(raw: string | null): ChatViewMode {
    if (raw === 'true') return 'concise'
    if (raw === 'verbose') return 'verbose'
    return DEFAULT_CHAT_VIEW_MODE
}

// One shared snapshot so the session header toggle, the chat thread and the
// settings page update together within a tab; `storage` covers other tabs.
let lastStorageValue = safeGetItem()
let currentValue = parseChatViewMode(lastStorageValue ?? null)
const listeners = new Set<() => void>()

function setCurrentValue(value: ChatViewMode): void {
    if (value === currentValue) return
    currentValue = value
    for (const listener of listeners) listener()
}

function refreshFromStorage(): void {
    const raw = safeGetItem()
    // A missing value resets the preference; a failed read keeps the in-memory
    // choice. Comparing raw values also preserves a choice that failed to save.
    if (raw === undefined || raw === lastStorageValue) return
    lastStorageValue = raw
    setCurrentValue(parseChatViewMode(raw))
}

function handleStorage(event: StorageEvent): void {
    if (event.key === null) {
        refreshFromStorage()
    } else if (event.key === CHAT_VIEW_MODE_STORAGE_KEY) {
        lastStorageValue = event.newValue
        setCurrentValue(parseChatViewMode(event.newValue))
    }
}

function subscribe(listener: () => void): () => void {
    if (listeners.size === 0 && isBrowser()) {
        window.addEventListener('storage', handleStorage)
        // Catch changes made while this tab was outside chat/settings.
        refreshFromStorage()
    }
    listeners.add(listener)
    return () => {
        listeners.delete(listener)
        if (listeners.size === 0 && isBrowser()) {
            window.removeEventListener('storage', handleStorage)
        }
    }
}

function getSnapshot(): ChatViewMode {
    return currentValue
}

export function useChatViewMode(): {
    chatViewMode: ChatViewMode
    setChatViewMode: (value: ChatViewMode) => void
} {
    const chatViewMode = useSyncExternalStore(subscribe, getSnapshot, () => DEFAULT_CHAT_VIEW_MODE)

    const setChatViewMode = useCallback((value: ChatViewMode) => {
        persistPreference(value)
        setCurrentValue(value)
    }, [])

    return { chatViewMode, setChatViewMode }
}
