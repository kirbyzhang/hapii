import type { LocalTranscript, LocalTranscriptSummary } from '@hapi/protocol/localTranscript'
import { piToTranscript, piToTranscriptSummary } from '@hapi/protocol/localTranscript'
import type { PiLocalSessionSummary, PiLocalSessionWithMessages } from '@hapi/protocol/apiTypes'
import { listLocalPiSessionSummaries, listLocalPiSessionsWithMessagesByIds } from '../../piSessions'
import type { CliLocalSessionSource, LocalSessionSourceListItem } from '../types'
import type { PiBackend } from '@/agent/agentLaunchCommand'

function toItem(session: PiLocalSessionSummary | PiLocalSessionWithMessages, backend: PiBackend): LocalSessionSourceListItem {
    return 'messages' in session
        ? piToTranscript(session as PiLocalSessionWithMessages, backend)
        : piToTranscriptSummary(session, backend)
}

function createPiLocalSessionSource(backend: PiBackend): CliLocalSessionSource {
    return {
        flavor: backend,
        list: ({ sessionIds }) => {
            const sessions = sessionIds
                ? listLocalPiSessionsWithMessagesByIds(new Set(sessionIds), backend)
                : listLocalPiSessionSummaries(undefined, backend)
            return sessions.map((session) => toItem(session, backend)) as Array<LocalTranscriptSummary | LocalTranscript>
        }
    }
}

export const piLocalSessionSource = createPiLocalSessionSource('pi')
export const ompLocalSessionSource = createPiLocalSessionSource('omp')
