import type { SessionSummary } from '@/types/api'
import { reconcileDelayedListSession } from './sessionPatch'

/** A summary has only a capped request slice, so keep coherent derived fields. */
export function mergeSessionSummarySnapshot(current: SessionSummary | undefined, incoming: SessionSummary): {
    summary: SessionSummary
    needsRefetch: boolean
} {
    const currentClock = current?.lastUserMessageAt ?? 0
    const incomingClock = incoming.lastUserMessageAt ?? 0
    return {
        summary: reconcileDelayedListSession(current, incoming),
        // Neither capped summary has all requests at both new watermarks.
        needsRefetch: current !== undefined && (
            (currentClock > incomingClock && incoming.agentStateVersion > current.agentStateVersion)
            || (incomingClock > currentClock && current.agentStateVersion > incoming.agentStateVersion)
        )
    }
}
