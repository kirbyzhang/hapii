import { useEffect, useId, useRef, useState } from 'react'
import type { ApiClient } from '@/api/client'
import type { AgentState } from '@/types/api'
import type { ChatToolCall } from '@/chat/types'
import { RequestUserInputFooter } from '@/components/ToolCard/RequestUserInputFooter'
import { isDedicatedRequestUserInput, parseRequestUserInputInput, shouldShowInQuestionsPanel } from '@/components/ToolCard/requestUserInput'
import { getChatPendingRequestEntries } from '@/lib/pendingRequests'
import { useTranslation } from '@/lib/use-translation'

/** Read current requests independently of transcript pagination. */
export function AsyncQuestionsPanel(props: {
    api: ApiClient
    sessionId: string
    requests: AgentState['requests']
    lastUserMessageAt?: number
    disabled: boolean
    onRefresh: () => void
    targetRequestId?: string
    targetVersion?: number
    onTargetConsumed?: () => void
}) {
    const { t } = useTranslation()
    const [expansion, setExpansion] = useState<{ open: boolean; requestKey: string | null }>()
    const [highlightedRequestId, setHighlightedRequestId] = useState<string | null>(null)
    const contentId = useId()
    const requestRefs = useRef(new Map<string, HTMLDetailsElement>())
    const highlightTimerRef = useRef<number | null>(null)
    const requests = getChatPendingRequestEntries({ requests: props.requests }, props.lastUserMessageAt)
        .filter(([, request]) => shouldShowInQuestionsPanel(request.tool, request.arguments))
        .sort(([aId, a], [bId, b]) => (a.createdAt ?? 0) - (b.createdAt ?? 0) || aId.localeCompare(bId))
    const requestIds = requests.map(([id]) => id).join('\u0000')
    const latestDedicatedRequest = requests.filter(([, request]) => isDedicatedRequestUserInput(request.tool, request.arguments)).at(-1)
    const dedicatedRequestKey = latestDedicatedRequest ? `${props.sessionId}:${latestDedicatedRequest[0]}` : null
    const expanded = expansion?.requestKey === dedicatedRequestKey ? expansion.open : dedicatedRequestKey !== null

    useEffect(() => () => {
        if (highlightTimerRef.current !== null) {
            window.clearTimeout(highlightTimerRef.current)
        }
    }, [])

    useEffect(() => {
        const targetRequestId = props.targetRequestId
        if (!targetRequestId || !requests.some(([id]) => id === targetRequestId)) return
        setExpansion({ open: true, requestKey: dedicatedRequestKey })
        setHighlightedRequestId(targetRequestId)
        const openTimer = window.setTimeout(() => {
            const target = requestRefs.current.get(targetRequestId)
            if (!target) return
            target.open = true
            target.scrollIntoView?.({ block: 'center', behavior: 'smooth' })
            target.focus({ preventScroll: true })
            props.onTargetConsumed?.()
        }, 0)
        if (highlightTimerRef.current !== null) {
            window.clearTimeout(highlightTimerRef.current)
        }
        highlightTimerRef.current = window.setTimeout(() => {
            setHighlightedRequestId(null)
            highlightTimerRef.current = null
        }, 1_800)
        return () => {
            window.clearTimeout(openTimer)
        }
    }, [props.onTargetConsumed, props.targetRequestId, props.targetVersion, requestIds, dedicatedRequestKey])

    if (requests.length === 0) return null

    return (
        <section className="mx-auto mb-2 w-full max-w-content rounded-xl border border-[var(--app-border)] bg-[var(--app-bg)]" aria-label={t('chat.asyncQuestions.title')}>
            <button
                type="button"
                className="flex w-full items-center gap-2 rounded-xl px-3 py-2 text-left text-sm hover:bg-[var(--app-subtle-bg)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--app-link)]"
                aria-expanded={expanded}
                aria-controls={contentId}
                onClick={() => setExpansion({ open: !expanded, requestKey: dedicatedRequestKey })}
            >
                <span aria-hidden="true">{expanded ? '▾' : '▸'}</span>
                <span className="min-w-0 flex-1 font-medium">{t('chat.asyncQuestions.title')}</span>
                <span className="rounded-full bg-[var(--app-subtle-bg)] px-2 text-xs tabular-nums">{requests.length}</span>
            </button>
            {/* Keep forms mounted so collapsing never discards a draft. */}
            <div id={contentId} hidden={!expanded} className="max-h-[35dvh] overflow-y-auto overscroll-contain px-3 pb-3">
                {!latestDedicatedRequest ? <p className="text-xs text-[var(--app-hint)]">{t('chat.asyncQuestions.hint')}</p> : null}
                {requests.map(([id, request]) => {
                    const tool: ChatToolCall = {
                        id,
                        name: request.tool,
                        input: request.arguments,
                        state: 'pending',
                        createdAt: request.createdAt ?? 0,
                        startedAt: null,
                        completedAt: null,
                        execStartedAt: null,
                        execCompletedAt: null,
                        description: null,
                        // Replies must use the request key, not the correlated toolCallId.
                        permission: { id, status: 'pending' }
                    }
                    return (
                        <details
                            key={`${props.sessionId}:${id}`}
                            ref={(element) => {
                                if (element) requestRefs.current.set(id, element)
                                else requestRefs.current.delete(id)
                            }}
                            data-pending-request-id={id}
                            open={isDedicatedRequestUserInput(request.tool, request.arguments)}
                            tabIndex={-1}
                            className={`mt-2 rounded-lg border p-2 outline-none transition-shadow ${highlightedRequestId === id
                                ? 'border-[#FF9500] ring-2 ring-[#FF9500]/40'
                                : 'border-[var(--app-border)]'}`}
                        >
                            <summary className="cursor-pointer break-words text-sm font-medium">
                                {parseRequestUserInputInput(request.arguments).questions.map((question) => question.question).filter(Boolean).join(' · ') || t('tool.question')}
                            </summary>
                            <RequestUserInputFooter
                                api={props.api}
                                sessionId={props.sessionId}
                                tool={tool}
                                disabled={props.disabled}
                                onDone={props.onRefresh}
                            />
                        </details>
                    )
                })}
            </div>
        </section>
    )
}
