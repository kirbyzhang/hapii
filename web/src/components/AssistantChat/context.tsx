import type { ReactNode } from 'react'
import { createContext, useCallback, useContext, useMemo, useRef, useState } from 'react'
import { ChatCodeWrapScrollContext, type ChatCodeWrapScroll } from './code-wrap-scroll-context'
import type { ApiClient } from '@/api/client'
import type { TerminalToolDisplayMode } from '@/hooks/useToolCardDisplayMode'
import type { SessionMetadataSummary } from '@/types/api'
import { haveSameEntries } from '@/lib/stable-entries'

export type OlderHistoryLoadResult = 'loaded' | 'transient-stop' | 'terminal-stop'

export type HappyChatContextValue = {
    api: ApiClient
    sessionId: string
    metadata: SessionMetadataSummary | null
    terminalToolDisplayMode: TerminalToolDisplayMode
    /** Hub-wide AGENT_NOTIFY_SUMMARY chat display; polled once at chat shell. */
    showSessionSummaryInChat: boolean
    /** Effective hub input translation for this session; labels in-flight sends "Translating…". */
    inputTranslationEnabled?: boolean
    disabled: boolean
    allowInactiveFork?: boolean
    onRefresh: () => void
    codexPlanProposalId?: string | null
    onContinuePlan?: (planId: string) => void
    continuedPlanIds?: ReadonlySet<string>
    onRetryMessage?: (localId: string) => void
    historyActionPending?: boolean
    onBranchConversation?: (messageLocalId?: string, messageId?: string) => void
    onForkConversation?: (messageLocalId?: string) => Promise<void>
    onRewindConversation?: (messageLocalId: string) => Promise<void>
    isLatestCompletedBoundary?: (messageId: string) => boolean
    assistantForkPoints?: ReadonlyMap<string, string>
    onShareTurn?: (
        messageElement: HTMLElement | string | null,
        clientY?: number,
        fallbackSnapshot?: { html: string; text: string; role?: 'user' | 'assistant' }
    ) => void
    hasMoreMessages: boolean
    isSyncingTail: boolean
    isLoadingMoreMessages: boolean
    onNestedScrollFollowChange?: (followLatest: boolean) => void
    loadOlderMessagesPreservingScroll: () => Promise<OlderHistoryLoadResult>
}

// Only tool groups hydrate from older pages. A sync starting or finishing
// must not invalidate every message, Markdown tree, and action in the thread.
type HistoryStatus = Pick<HappyChatContextValue, 'hasMoreMessages' | 'isSyncingTail' | 'isLoadingMoreMessages'>
type RowContext = Omit<HappyChatContextValue, keyof HistoryStatus>
const HappyChatContext = createContext<RowContext | null>(null)
const HistoryStatusContext = createContext<HistoryStatus | null>(null)

export function useChatHistoryStatus() {
    const status = useContext(HistoryStatusContext)
    if (!status) throw new Error('HappyChatProvider is missing')
    return status
}

const NO_CONTINUED_PLAN_IDS: ReadonlySet<string> = new Set()

function equalContextValues(a: RowContext, b: RowContext): boolean {
    const keys = Object.keys(a) as (keyof RowContext)[]
    if (keys.length !== Object.keys(b).length) return false
    for (const key of keys) {
        if (!haveSameEntries(a[key], b[key])) return false
    }
    return true
}

export function HappyChatProvider(props: {
    value: HappyChatContextValue
    codeWrapScroll?: ChatCodeWrapScroll
    children: ReactNode
}) {
    // Keep dismissal outside virtualized cards so recycling cannot revive a menu.
    const [continued, setContinued] = useState<{ sessionId: string; ids: ReadonlySet<string> }>({
        sessionId: props.value.sessionId, ids: new Set()
    })
    const ids = continued.sessionId === props.value.sessionId ? continued.ids : NO_CONTINUED_PLAN_IDS
    const latestValueRef = useRef(props.value)
    latestValueRef.current = props.value

    const onContinuePlan = useCallback((planId: string) => {
        const latest = latestValueRef.current
        if (!latest.onContinuePlan) return
        if (latest.disabled || latest.codexPlanProposalId !== planId || ids.has(planId)) return
        setContinued({ sessionId: latest.sessionId, ids: new Set([...ids, planId]) })
        latest.onContinuePlan(planId)
    }, [ids])

    const { hasMoreMessages, isSyncingTail, isLoadingMoreMessages, ...candidate } = props.value
    const status = useMemo(() => ({ hasMoreMessages, isSyncingTail, isLoadingMoreMessages }),
        [hasMoreMessages, isSyncingTail, isLoadingMoreMessages])
    candidate.continuedPlanIds = ids
    candidate.onContinuePlan = props.value.onContinuePlan ? onContinuePlan : undefined
    // Rows subscribe to this context. A fresh object on every chat re-render
    // would re-render all of them even when only one block changed.
    const stableValueRef = useRef<RowContext | null>(null)
    if (!stableValueRef.current || !equalContextValues(stableValueRef.current, candidate)) {
        stableValueRef.current = candidate
    }
    const value = stableValueRef.current
    return (
        <HappyChatContext.Provider value={value}>
            <HistoryStatusContext.Provider value={status}>
                <ChatCodeWrapScrollContext.Provider value={props.codeWrapScroll}>
                    {props.children}
                </ChatCodeWrapScrollContext.Provider>
            </HistoryStatusContext.Provider>
        </HappyChatContext.Provider>
    )
}

export function useOptionalHappyChatContext(): RowContext | null {
    return useContext(HappyChatContext)
}

export function useHappyChatContext(): RowContext {
    const ctx = useOptionalHappyChatContext()
    if (!ctx) {
        throw new Error('HappyChatContext is missing')
    }
    return ctx
}
