import { afterEach, describe, expect, it, spyOn } from 'bun:test'
import { MACHINE_CAPABILITIES, type PrepareExternalFileResponse } from '@hapi/protocol'
import { RpcRegistry } from '../socket/rpcRegistry'
import { Store } from '../store'
import { RpcGateway } from './rpcGateway'
import { SyncEngine } from './syncEngine'

const engines: SyncEngine[] = []
const principal = { namespace: 'default', userId: 42 }
const prepared: PrepareExternalFileResponse = { success: true, file: {
    token: '11c11111-1111-4111-8111-111111111111', requestedPath: '/mnt/data/report.pdf',
    path: '/mnt/data/report.pdf', fileName: 'report.pdf', size: 12, modified: 100, expiresAt: 200,
} }

function fixture(options: { active?: boolean; online?: boolean; namespace?: string; capability?: boolean } = {}) {
    const engine = new SyncEngine(new Store(':memory:'), {} as never, new RpcRegistry(), { broadcast() {} } as never)
    engines.push(engine)
    const session = engine.getOrCreateSession('external-download', {
        path: '/workspace', host: 'runner-host', machineId: 'original', flavor: 'codex',
        lifecycleState: options.active ? 'running' : 'archived',
    }, null, 'default')
    if (options.active) engine.handleSessionAlive({ sid: session.id, time: Date.now(), thinking: false })
    engine.getOrCreateMachine('original', {
        host: 'runner-host', platform: 'linux', happyCliVersion: 'test',
        capabilities: options.capability === false ? [] : [MACHINE_CAPABILITIES.ExternalFileDownload],
    }, { status: 'running' }, options.namespace ?? 'default')
    if (options.online !== false) engine.handleMachineAlive({ machineId: 'original', time: Date.now() })
    const gateway = (engine as unknown as { rpcGateway: RpcGateway }).rpcGateway
    return { engine, sessionId: session.id, gateway }
}

afterEach(() => { for (const engine of engines.splice(0)) engine.stop() })

describe('external file download routing', () => {
    it.each([false, true])('uses the exact runner without restarting the agent (active=%s)', async active => {
        const { engine, sessionId, gateway } = fixture({ active })
        const prepare = spyOn(gateway, 'prepareExternalFile').mockResolvedValue(prepared)
        const normalRead = spyOn(gateway, 'readSessionFile')
        expect(await engine.prepareExternalFile(sessionId, principal, '/mnt/data/report.pdf')).toEqual({
            ...prepared, machineId: 'original', machineName: 'runner-host',
        })
        expect(prepare).toHaveBeenCalledWith('original', {
            sessionId, ownerId: '["default",42]', path: '/mnt/data/report.pdf',
        }, 'default')
        expect(normalRead).not.toHaveBeenCalled()
    })

    it('does not fall back to a different machine with the same hostname', async () => {
        const { engine, sessionId, gateway } = fixture({ online: false })
        engine.getOrCreateMachine('other', {
            host: 'runner-host', platform: 'linux', happyCliVersion: 'test',
            capabilities: [MACHINE_CAPABILITIES.ExternalFileDownload],
        }, { status: 'running' }, 'default')
        engine.handleMachineAlive({ machineId: 'other', time: Date.now() })
        const prepare = spyOn(gateway, 'prepareExternalFile')
        expect((await engine.prepareExternalFile(sessionId, principal, '/report.pdf')).success).toBe(false)
        expect(prepare).not.toHaveBeenCalled()
    })

    it('denies access across namespaces even if a machine id is known', async () => {
        for (const options of [{}, { namespace: 'other' }]) {
            const { engine, sessionId, gateway } = fixture(options)
            const prepare = spyOn(gateway, 'prepareExternalFile')
            const requestPrincipal = options.namespace ? principal : { namespace: 'other', userId: 42 }
            expect((await engine.prepareExternalFile(sessionId, requestPrincipal, '/report.pdf')).success).toBe(false)
            expect(prepare).not.toHaveBeenCalled()
        }
    })

    it('reports an old runner without attempting an unguarded read', async () => {
        const { engine, sessionId, gateway } = fixture({ capability: false })
        const prepare = spyOn(gateway, 'prepareExternalFile')
        const response = await engine.prepareExternalFile(sessionId, principal, '/report.pdf')
        expect(response.success).toBe(false)
        if (!response.success) expect(response.error).toContain('Update')
        expect(prepare).not.toHaveBeenCalled()
    })

    it('binds confirmation and cancellation to the authenticated user and session', async () => {
        const { engine, sessionId, gateway } = fixture()
        const decide = spyOn(gateway, 'decideExternalFile').mockResolvedValue({ success: true, cancelled: true })
        await engine.decideExternalFile(sessionId, principal, 'token', false)
        expect(decide).toHaveBeenLastCalledWith('original', { sessionId, ownerId: '["default",42]', token: 'token', approve: false }, 'default')
        await engine.decideExternalFile(sessionId, { ...principal, userId: 43 }, 'token', true)
        expect(decide).toHaveBeenLastCalledWith('original', { sessionId, ownerId: '["default",43]', token: 'token', approve: true }, 'default')
    })
})
