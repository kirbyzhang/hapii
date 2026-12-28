import { mergeReadState } from '@hapi/protocol'
import type { AgentState, Session, SessionPatch, SessionSummary } from '@/types/api'

// Pure session-patch application logic, extracted from useSSE.ts so the rules
// are importable without React (unit tests, fixture generation, native-client
// contract references). useSSE re-exports these — hook consumers are unchanged.

// Version-monotonicity gate for structured patches carrying metadata or
// agentState. SSE reconnects + per-query invalidation can leave the cache
// holding state that's NEWER than a buffered older patch about to replay;
// applying that older patch would regress resume / session-id / pending-
// requests state. Replacing a versioned field requires a strictly newer
// version. Equal versions may supply missing request instance IDs.
export function isNewerVersionedPatch(patchVersion: number, currentVersion: number): boolean {
    return patchVersion > currentVersion
}

/** At equal state versions, older hubs may omit issuance IDs on otherwise matching requests. */
export function fillMissingPendingRequestInstanceIds(current: AgentState, incoming: AgentState | null | undefined): AgentState {
    const currentRequests = current.requests
    const incomingRequests = incoming?.requests
    if (!currentRequests || !incomingRequests) return current

    let enriched: AgentState['requests']
    for (const [id, request] of Object.entries(currentRequests)) {
        if (request.instanceId || !Object.hasOwn(incomingRequests, id)) continue
        const candidate = incomingRequests[id]
        if (!candidate.instanceId || candidate.tool !== request.tool) continue
        enriched ??= { ...currentRequests }
        enriched[id] = { ...request, instanceId: candidate.instanceId }
    }
    return enriched ? { ...current, requests: enriched } : current
}

/**
 * True when applying `patch` to `session` would change nothing that renders.
 *
 * Keep-alive patches re-send fields about every ~10s. SessionHeader reads
 * `activeAt` for relative age, but `formatRelativeTime` only changes at
 * minute boundaries (`just now` while delta < 60s). Sub-minute `activeAt`
 * moves are therefore skipped here so the detail cache does not replace the
 * Session object (and re-render SessionChat / HappyThread) six times a
 * minute for an invisible label change. A delta of ≥60s is still
 * render-relevant so the header stays on `just now` for live sessions.
 * The session-list path still uses `isRenderIrrelevantPatch` (useSSE.ts),
 * which ignores `activeAt` entirely.
 */
export function isRenderIrrelevantSessionPatch(session: Session, patch: SessionPatch): boolean {
    const current = session as unknown as Record<string, unknown>
    for (const [key, value] of Object.entries(patch)) {
        if (
            key === 'activeAt'
            && typeof value === 'number'
            && Math.abs(value - session.activeAt) < 60_000
        ) {
            continue
        }
        if (current[key] !== value) {
            return false
        }
    }
    return true
}

/**
 * Apply a validated SessionPatch onto a detail Session. Returns null when
 * nothing render-relevant changed (keep prior object identity). Field-by-field
 * only — never wholesale-spread versioned `{ version, value }` wrappers.
 * Exported for unit tests (Copilot mode keep-alive must not be dropped).
 */
export function applySessionDetailPatch(session: Session, patch: SessionPatch): Session | null {
    if (isRenderIrrelevantSessionPatch(session, patch)) {
        return null
    }
    let changed = false
    const nextSession: Session = { ...session }
    const assign = <K extends keyof Session>(key: K, value: Session[K]) => {
        if (nextSession[key] !== value) {
            nextSession[key] = value
            changed = true
        }
    }
    if (patch.contentRevision !== undefined) assign('contentRevision', Math.max(session.contentRevision ?? 0, patch.contentRevision))
    if (patch.readState) assign('readState', mergeReadState(session.readState, patch.readState))
    // Same dual, unordered SSE streams as the list summary (#1717 cold-review
    // round 27): a stale `thinking` patch can arrive here after a fresher one
    // already landed via the other stream. Ordered by `thinkingRevision`
    // (monotonic, hub-issued), not `thinkingAt` (CLI-reported, clamped —
    // two transitions can land in the same clamped-to-"now" millisecond and
    // carry an identical value). An absent `thinkingRevision` (older hub)
    // takes the patch unconditionally, preserving prior behaviour.
    //
    // `thinkingRevision` lives only in the hub's in-memory cache (#1717 bot
    // review) — a restart resets every session's counter to 0, but an open
    // tab keeps whatever higher value it cached from the PREVIOUS process.
    // A reported 0 can therefore never actually be stale: it is either a
    // session that has never been bumped (nothing fresher exists to lose
    // to) or a post-restart reset (the cached higher value describes a
    // process that no longer exists). Either way it must win outright,
    // exactly like the absent case just above.
    //
    // That exception alone only covers the instant nothing has ticked yet
    // after a restart — if some OTHER session's activity bumps the new
    // process's counter to a small positive number before this patch
    // lands, the comparison above is none the wiser (#1717 cold-review
    // round 30). `hubGeneration` closes that gap directly: a patch from a
    // DIFFERENT process than the one this cached session describes makes
    // every cached revision stale, not just a reported 0.
    const differentHubGeneration = patch.hubGeneration !== undefined
        && session.hubGeneration !== undefined
        && patch.hubGeneration !== session.hubGeneration
    // Within a CONFIRMED same generation, a reported 0 is just a number —
    // trusting it unconditionally would let a genuinely stale, delayed
    // patch from EARLIER in this same process roll back a LATER revision
    // already applied (#1717 cold-review round 32). Known-same-generation
    // is strictly more informative than "unknown" and should always defer
    // to the ordinary `>=` comparison instead of the restart heuristic.
    const sameHubGeneration = patch.hubGeneration !== undefined
        && session.hubGeneration !== undefined
        && patch.hubGeneration === session.hubGeneration
    if (
        differentHubGeneration
        || patch.thinkingRevision === undefined
        || (patch.thinkingRevision === 0 && !sameHubGeneration)
        || patch.thinkingRevision >= (session.thinkingRevision ?? 0)
    ) {
        if (patch.thinking !== undefined) assign('thinking', patch.thinking)
        if (patch.thinkingConfirmed !== undefined) assign('thinkingConfirmed', patch.thinkingConfirmed)
        if (patch.thinkingAt !== undefined) assign('thinkingAt', patch.thinkingAt)
        if (patch.thinkingRevision !== undefined) assign('thinkingRevision', patch.thinkingRevision)
        // `active`/`activeAt`/`activeTurnStartedAt` are presence, not thinking
        // state, but the hub bumps `thinkingRevision` on every path that
        // touches them too (handleSessionAlive, handleSessionEnd,
        // expireInactive, markMessageQueued) — so a patch trusted enough to
        // update thinking is trusted enough to update presence, and one
        // stale on an untrusted patch must leave ALL of them alone (#1717
        // cold-review round 33).
        if (patch.active !== undefined) assign('active', patch.active)
        if (patch.activeAt !== undefined) assign('activeAt', patch.activeAt)
        if (patch.activeTurnStartedAt !== undefined) assign('activeTurnStartedAt', patch.activeTurnStartedAt)
    }
    if (patch.hubGeneration !== undefined) assign('hubGeneration', patch.hubGeneration)
    // Monotonic with hub applySessionPatch: a rejected stale
    // metadata/agentState replay must not rewind updatedAt.
    if (patch.updatedAt !== undefined) {
        const nextUpdatedAt = Math.max(nextSession.updatedAt, patch.updatedAt)
        assign('updatedAt', nextUpdatedAt)
    }
    if (patch.lastUserMessageAt !== undefined) {
        assign('lastUserMessageAt', Math.max(nextSession.lastUserMessageAt ?? 0, patch.lastUserMessageAt))
    }
    if (patch.model !== undefined) assign('model', patch.model)
    if (patch.modelReasoningEffort !== undefined) assign('modelReasoningEffort', patch.modelReasoningEffort)
    if (patch.effort !== undefined) assign('effort', patch.effort)
    if (Object.prototype.hasOwnProperty.call(patch, 'serviceTier')) {
        assign('serviceTier', patch.serviceTier ?? null)
    }
    if (patch.permissionMode !== undefined) assign('permissionMode', patch.permissionMode)
    if (patch.collaborationMode !== undefined) assign('collaborationMode', patch.collaborationMode)
    if (patch.copilotAgentMode !== undefined) assign('copilotAgentMode', patch.copilotAgentMode)
    if (patch.backgroundTaskCount !== undefined) assign('backgroundTaskCount', patch.backgroundTaskCount)
    if (patch.backgroundTasks !== undefined) assign('backgroundTasks', patch.backgroundTasks)
    if (patch.derivedToolWork !== undefined) assign('derivedToolWork', patch.derivedToolWork)
    // Version gates: dual SSE can deliver duplicates out of order.
    // Only mark changed when a strictly newer version lands —
    // otherwise keep previous object identity (no redundant render).
    if (patch.todos !== undefined && isNewerVersionedPatch(patch.todos.version, nextSession.todosUpdatedAt ?? 0)) {
        nextSession.todos = patch.todos.value
        nextSession.todosUpdatedAt = patch.todos.version
        changed = true
    }
    if (patch.teamState !== undefined && isNewerVersionedPatch(patch.teamState.version, nextSession.teamStateUpdatedAt ?? 0)) {
        nextSession.teamState = patch.teamState.value ?? undefined
        nextSession.teamStateUpdatedAt = patch.teamState.version
        changed = true
    }
    if (patch.metadata !== undefined && isNewerVersionedPatch(patch.metadata.version, nextSession.metadataVersion)) {
        nextSession.metadata = patch.metadata.value
        nextSession.metadataVersion = patch.metadata.version
        changed = true
    }
    if (patch.agentState !== undefined) {
        const { version, value } = patch.agentState
        if (!Number.isFinite(session.agentStateVersion) || isNewerVersionedPatch(version, session.agentStateVersion)) {
            assign('agentState', value)
            assign('agentStateVersion', version)
        } else if (version === session.agentStateVersion && session.agentState) {
            assign('agentState', fillMissingPendingRequestInstanceIds(session.agentState, value))
        }
    }
    return changed ? nextSession : null
}

/**
 * True when the thinking and presence fields of a full session snapshot are
 * older than the cached ones (#1717, #2710). Snapshots arrive on both SSE
 * streams with no ordering between them.
 *
 * Ordered by `thinkingRevision` (monotonic, hub-issued), not `thinkingAt`
 * (CLI-reported, clamped, so two transitions can share one value). The hub
 * resets it to 0 on restart, so a snapshot from another `hubGeneration` always
 * wins, and so does a 0 unless both sides are known to be the same process.
 */
export function isStaleThinkingSnapshot(
    cached: Pick<Session, 'thinkingRevision' | 'hubGeneration'>,
    incoming: Pick<Session, 'thinkingRevision' | 'hubGeneration'>
): boolean {
    const generationsKnown = cached.hubGeneration !== undefined && incoming.hubGeneration !== undefined
    const sameHubGeneration = generationsKnown && cached.hubGeneration === incoming.hubGeneration
    if (generationsKnown && !sameHubGeneration) return false
    const incomingRevision = incoming.thinkingRevision ?? 0
    if (incomingRevision === 0 && !sameHubGeneration) return false
    return (cached.thinkingRevision ?? 0) > incomingRevision
}

/**
 * Merge a full session snapshot into the cached detail Session. The hub bumps
 * `thinkingRevision` whenever it changes presence or the turn start too, and
 * when it resets background work as a session ends, so a stale snapshot must
 * not bring any of them back.
 */
export function mergeSessionDetailSnapshot(cached: Session | undefined, incoming: Session): Session {
    if (cached && cached.id !== incoming.id) return incoming
    return {
        ...incoming,
        lastUserMessageAt: incoming.lastUserMessageAt === undefined
            ? cached?.lastUserMessageAt
            : Math.max(cached?.lastUserMessageAt ?? 0, incoming.lastUserMessageAt),
        ...(cached && cached.agentStateVersion > incoming.agentStateVersion
            ? { agentState: cached.agentState, agentStateVersion: cached.agentStateVersion } : {}),
        ...(cached && cached.metadataVersion > incoming.metadataVersion
            ? { metadata: cached.metadata, metadataVersion: cached.metadataVersion } : {}),
        ...(cached && (cached.notifyUpdatedAt ?? 0) > (incoming.notifyUpdatedAt ?? 0)
            ? { lastNotify: cached.lastNotify, blockedAck: cached.blockedAck, notifyUpdatedAt: cached.notifyUpdatedAt } : {}),
        ...(cached !== undefined && isStaleThinkingSnapshot(cached, incoming)
            ? {
                active: cached.active,
                // Only moves forward, and a queued turn's patch leaves it out.
                activeAt: Math.max(cached.activeAt, incoming.activeAt),
                activeTurnStartedAt: cached.activeTurnStartedAt,
                thinking: cached.thinking,
                thinkingConfirmed: cached.thinkingConfirmed,
                thinkingAt: cached.thinkingAt,
                thinkingRevision: cached.thinkingRevision,
                backgroundTaskCount: cached.backgroundTaskCount,
                backgroundTasks: cached.backgroundTasks,
                derivedToolWork: cached.derivedToolWork
            }
            : {}),
        contentRevision: Math.max(cached?.contentRevision ?? 0, incoming.contentRevision ?? 0),
        readState: mergeReadState(cached?.readState, incoming.readState)
    }
}

/**
 * Reconcile a (possibly delayed) REST list session against the cached list
 * summary for the same row, preferring whichever side's blocker-relevant
 * fields are actually newer (#1717). Extracted from `useSessions.ts`'s
 * `queryFn` so the rule is unit-testable without rendering the hook.
 *
 * A list GET can be captured BEFORE an SSE-applied clear/dismissal and still
 * land AFTER it (slow network, tab backgrounded, etc.) — the blocker fields
 * each carry their own revision for exactly this, so the newer side wins
 * per field rather than letting whichever response happens to arrive last
 * overwrite a cache the other channel already brought up to date.
 */
export function reconcileDelayedListSession(
    prior: SessionSummary | undefined,
    incoming: SessionSummary
): SessionSummary {
    // A list GET can be captured BEFORE a clear and land after SSE applied
    // it, which would re-block the row from a stale body.
    const priorNotifyAt = prior?.notifyUpdatedAt ?? 0
    const keepPriorNotify = prior !== undefined
        && priorNotifyAt > (incoming.notifyUpdatedAt ?? 0)
    // Pending requests move on `agentStateVersion`, which advances when a
    // prompt is ANSWERED even though the notify revision may not. Governing
    // them by the notify revision let a stale snapshot restore an answered
    // prompt.
    // User input also supersedes prompts. Keep the entire derived bundle
    // together until both watermarks catch up, including the uncapped refs.
    const priorClock = prior?.lastUserMessageAt ?? 0
    const incomingClock = incoming.lastUserMessageAt ?? 0
    const keepPriorPending = prior !== undefined && (priorClock > incomingClock
        || (prior.agentStateVersion ?? 0) > (incoming.agentStateVersion ?? 0))
    // Dismissals affect overflow selection only for the same request set.
    const keepPriorRefs = prior !== undefined && (keepPriorPending || (keepPriorNotify
        && prior.agentStateVersion === incoming.agentStateVersion && priorClock === incomingClock))
    const keepPriorThinking = prior !== undefined && isStaleThinkingSnapshot(prior, incoming)
    return {
        ...incoming,
        // `active`/`activeAt` are presence, not thinking state, but the hub
        // bumps `thinkingRevision` on every path that touches them too
        // (handleSessionAlive, handleSessionEnd, expireInactive) — so the
        // SAME staleness check applies. Without it, a list GET captured
        // while a permission prompt was live (active: true) can arrive
        // after a session-end SSE patch already landed, reviving presence
        // a later event already retired (#1717 cold-review round 33).
        ...(keepPriorThinking && prior !== undefined ? { active: prior.active, activeAt: prior.activeAt } : {}),
        ...(keepPriorThinking && prior !== undefined
            ? {
                thinking: prior.thinking,
                thinkingConfirmed: prior.thinkingConfirmed,
                thinkingAt: prior.thinkingAt,
                thinkingRevision: prior.thinkingRevision
            }
            : {}),
        // The pending-request fields are part of the same blocker picture:
        // keeping the newer footer while taking older pending data brought an
        // answered prompt back into Blocked and re-fired the arrival alert.
        ...(keepPriorNotify && prior !== undefined
            ? {
                lastNotify: prior.lastNotify ?? null,
                blockedAck: prior.blockedAck ?? null,
                notifyUpdatedAt: priorNotifyAt
            }
            : {}),
        ...(keepPriorPending && prior !== undefined
            ? {
                pendingRequestsCount: prior.pendingRequestsCount,
                pendingRequestKinds: prior.pendingRequestKinds,
                pendingRequests: prior.pendingRequests,
                firstPendingQuestionId: prior.firstPendingQuestionId,
                pendingRequestsNewestAt: prior.pendingRequestsNewestAt,
                agentStateVersion: prior.agentStateVersion
            }
            : {}),
        ...(keepPriorRefs && prior !== undefined
            ? { pendingRequestRefs: prior.pendingRequestRefs }
            : {}),
        lastUserMessageAt: Math.max(priorClock, incomingClock) || undefined,
        contentRevision: Math.max(prior?.contentRevision ?? 0, incoming.contentRevision ?? 0),
        readState: mergeReadState(prior?.readState, incoming.readState)
    }
}
