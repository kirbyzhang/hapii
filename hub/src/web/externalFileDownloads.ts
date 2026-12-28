import type { DecideExternalFileResponse, DecideExternalFileRpcResponse } from '@hapi/protocol'

type Approval = Extract<DecideExternalFileRpcResponse, { fileName: string }>
type Decide = (token: string, approve: boolean) => Promise<DecideExternalFileRpcResponse>
type Ticket = { approval: Approval; decide: Decide; timer: NodeJS.Timeout; expires: number }
const TICKET_TTL_MS = 30_000

export class ExternalFileDownloads {
    private readonly tickets = new Map<string, Ticket>()

    issue(approval: Approval, decide: Decide): DecideExternalFileResponse {
        const { fileName, size, nextToken } = approval
        const ticket = crypto.randomUUID()
        const timer = setTimeout(() => {
            this.tickets.delete(ticket)
            void decide(nextToken, false)
        }, TICKET_TTL_MS).unref()
        this.tickets.set(ticket, { approval, decide, timer, expires: performance.now() + TICKET_TTL_MS })
        return { success: true, fileName, size, ticket }
    }

    async redeem(request: Request): Promise<Response> {
        // A 204 leaves the chat open if a native form submission is stale.
        const invalid = new Response(null, { status: 204, headers: { 'Cache-Control': 'no-store' } })
        if (request.headers.get('content-type')?.split(';')[0] !== 'application/x-www-form-urlencoded') return invalid
        const ticket = new URLSearchParams(await request.text()).get('ticket')
        if (!ticket) return invalid
        const grant = this.tickets.get(ticket)
        if (!grant || performance.now() >= grant.expires) return invalid
        this.tickets.delete(ticket)
        clearTimeout(grant.timer)

        const { approval, decide } = grant
        let remaining = approval.size
        let token: string | undefined = approval.nextToken
        let cancelled = false
        const cancel = () => {
            cancelled = true
            if (token) void decide(token, false)
            token = undefined
        }
        // A pull owns its token until the RPC returns. If the browser goes away
        // mid-read, discard the new continuation rather than replaying the old one.
        const stream = new ReadableStream<Uint8Array>({
            async pull(controller) {
                if (!token) return
                const current = token
                token = undefined
                const result = await decide(current, true)
                if (!result.success || !('content' in result)) throw new Error('External file unavailable')
                token = result.nextToken
                if (cancelled) return cancel()
                const bytes = Buffer.from(result.content, 'base64')
                remaining -= bytes.length
                if (token ? remaining <= 0 || !bytes.length : remaining !== 0) {
                    cancel()
                    throw new Error('Invalid external file length')
                }
                if (bytes.length) controller.enqueue(bytes)
                if (!token) controller.close()
            },
            cancel,
        })
        const name = encodeURIComponent(approval.fileName).replace(/['()*]/g, c => `%${c.charCodeAt(0).toString(16)}`)
        return new Response(stream, { headers: {
            'Content-Disposition': `attachment; filename*=UTF-8''${name}`,
            'Content-Type': 'application/octet-stream',
            'Content-Length': String(approval.size),
            'Cache-Control': 'private, no-store',
            'X-Content-Type-Options': 'nosniff',
            'X-Accel-Buffering': 'no',
        } })
    }
}
