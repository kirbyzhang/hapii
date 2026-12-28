import { describe, expect, it, mock } from 'bun:test'
import { Hono } from 'hono'
import type { SyncEngine, Session } from '../../sync/syncEngine'
import type { WebAppEnv } from '../middleware/auth'
import { createGitRoutes } from './git'
import type { DecideExternalFileResponse, DecideExternalFileRpcResponse } from '@hapi/protocol'
import { ExternalFileDownloads } from '../externalFileDownloads'

const token = '11c11111-1111-4111-8111-111111111111'
function app(denied = false) {
    const prepare = mock(async () => ({ success: false, error: 'test' }))
    const decide = mock(async (): Promise<DecideExternalFileRpcResponse> => ({ success: true, cancelled: true }))
    const engine = {
        resolveSessionAccess: () => denied
            ? { ok: false, reason: 'access-denied' }
            : { ok: true, sessionId: 'session', session: { id: 'session', namespace: 'default' } as Session },
        prepareExternalFile: prepare, decideExternalFile: decide,
    } as unknown as SyncEngine
    const server = new Hono<WebAppEnv>()
    server.use('*', async (c, next) => { c.set('namespace', 'default'); c.set('userId', 42); await next() })
    const downloads = new ExternalFileDownloads()
    server.post('/api/external-file/download', c => downloads.redeem(c.req.raw))
    server.route('/api', createGitRoutes(() => engine, downloads))
    const redeem = (ticket: string) => server.request('/api/external-file/download', {
        method: 'POST', body: new URLSearchParams({ ticket }),
    })
    const request = (action: string, body: unknown) => server.request(`/api/sessions/session/external-file/${action}`, {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
    })
    return { server, request, prepare, decide, redeem }
}

describe('external file authorization endpoints', () => {
    it('takes principal and machine selection from authenticated session state', async () => {
        const { request, prepare } = app()
        const response = await request('prepare', { path: '/mnt/data/report.pdf' })
        expect(response.status).toBe(200)
        expect(response.headers.get('cache-control')).toBe('no-store')
        expect(prepare).toHaveBeenCalledWith('session', { namespace: 'default', userId: 42 }, '/mnt/data/report.pdf')
    })

    it('passes only the single-use token and explicit decision', async () => {
        const { request, decide } = app()
        expect((await request('decide', { token, approve: false })).status).toBe(200)
        expect(decide).toHaveBeenCalledWith('session', { namespace: 'default', userId: 42 }, token, false)
        expect((await request('decide', { token, approve: true, path: '/other.pdf' })).status).toBe(400)
        expect((await request('decide', { token })).status).toBe(400)
        expect(decide).toHaveBeenCalledTimes(1)
    })

    it('exchanges one approval for one native attachment without exposing runner tokens', async () => {
        const { request, decide, redeem } = app()
        decide.mockResolvedValueOnce({ success: true, fileName: '資料.pdf', size: 5, nextToken: 'first' })
            .mockResolvedValueOnce({ success: true, content: btoa('abc'), nextToken: 'second' })
            .mockResolvedValueOnce({ success: true, content: btoa('de') })
        const approval = await (await request('decide', { token, approve: true })).json() as Extract<DecideExternalFileResponse, { ticket: string }>
        expect(approval).toEqual({ success: true, fileName: '資料.pdf', size: 5, ticket: expect.any(String) })
        expect(decide).toHaveBeenCalledTimes(1)
        expect((await redeem('first')).status).toBe(204)
        const response = await redeem(approval.ticket)
        expect(response.headers.get('content-disposition')).toBe(`attachment; filename*=UTF-8''${encodeURIComponent('資料.pdf')}`)
        expect(response.headers.get('content-length')).toBe('5')
        expect(await response.text()).toBe('abcde')
        expect(decide).toHaveBeenLastCalledWith('session', { namespace: 'default', userId: 42 }, 'second', true)
        expect((await redeem(approval.ticket)).status).toBe(204)
    })

    it('releases the remaining continuation on browser cancellation', async () => {
        const { request, decide, redeem } = app()
        decide.mockResolvedValueOnce({ success: true, fileName: 'a', size: 10, nextToken: 'first' })
            .mockResolvedValueOnce({ success: true, content: btoa('abc'), nextToken: 'second' })
        const { ticket } = await (await request('decide', { token, approve: true })).json() as { ticket: string }
        const response = await redeem(ticket)
        await response.body!.cancel()
        expect(decide).toHaveBeenLastCalledWith('session', { namespace: 'default', userId: 42 }, 'second', false)
    })

    it('fails the stream rather than silently saving a truncated file', async () => {
        const { request, decide, redeem } = app()
        decide.mockResolvedValueOnce({ success: true, fileName: 'a', size: 10, nextToken: 'first' })
            .mockResolvedValueOnce({ success: true, content: btoa('abc') })
        const { ticket } = await (await request('decide', { token, approve: true })).json() as { ticket: string }
        await expect((await redeem(ticket)).text()).rejects.toThrow('Invalid external file length')
    })

    it('rejects spoofed owner/machine fields and invalid JSON', async () => {
        const { server, request, prepare } = app()
        expect((await request('prepare', { path: '/report.pdf', ownerId: 'someone-else' })).status).toBe(400)
        expect((await request('prepare', { path: '/report.pdf', machineId: 'other' })).status).toBe(400)
        expect((await server.request('/api/sessions/session/external-file/prepare', { method: 'POST', body: 'invalid' })).status).toBe(400)
        expect(prepare).not.toHaveBeenCalled()
    })

    it('requires session access and never offers a GET download shortcut', async () => {
        const { server, request, prepare, decide } = app(true)
        expect((await request('prepare', { path: '/report.pdf' })).status).toBe(403)
        expect((await request('decide', { token, approve: true })).status).toBe(403)
        expect((await server.request('/api/sessions/session/external-file/prepare?path=/report.pdf')).status).toBe(404)
        expect(prepare).not.toHaveBeenCalled()
        expect(decide).not.toHaveBeenCalled()
    })
})
