import { isObject } from './utils'

/** OMP can return a background-job handle before a tool finishes, then publish
 * its terminal state through tool_execution_update. Exit codes and text alone
 * are not a completion signal: only the native async state is authoritative. */
export function getOmpAsyncTerminalStatus(value: unknown): 'completed' | 'failed' | null {
    if (!isObject(value) || !isObject(value.details) || !isObject(value.details.async)) return null
    const job = value.details.async
    if (typeof job.jobId !== 'string' || !job.jobId.trim() || typeof job.type !== 'string' || !job.type.trim()) return null
    switch (job.state) {
        case 'completed':
            return 'completed'
        case 'failed':
        case 'cancelled':
            return 'failed'
        default:
            return null
    }
}
