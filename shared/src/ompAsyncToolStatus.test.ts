import { describe, expect, it } from 'bun:test'
import { getOmpAsyncTerminalStatus } from './ompAsyncToolStatus'

describe('OMP async tool terminal state', () => {
    it.each([
        ['completed', 'completed'],
        ['failed', 'failed'],
        ['cancelled', 'failed'],
    ] as const)('recognizes native %s without requiring an exit code', (state, expected) => {
        expect(getOmpAsyncTerminalStatus({ details: { async: { state, jobId: 'job-1', type: 'bash' } } })).toBe(expected)
    })

    it.each(['running', 'pending', 'canceled', 'aborted', 'finished', 'unknown', '', null])('keeps %j open despite an exit code', state => {
        expect(getOmpAsyncTerminalStatus({ details: { async: { state, jobId: 'job-1', type: 'bash' }, exitCode: 0 } })).toBeNull()
    })

    it.each([
        null, [], 'completed', { state: 'completed' }, { details: { exitCode: 1 } },
        { details: { async: [] } }, { details: { async: { state: 'completed' } } },
        { details: { async: { state: 'completed', jobId: '', type: 'bash' } } },
        { details: { async: { state: 'completed', jobId: 'job-1', type: 1 } } },
    ].map(value => ({ value })))('ignores malformed or unrelated payload $value', ({ value }) => {
        expect(getOmpAsyncTerminalStatus(value)).toBeNull()
    })
})
