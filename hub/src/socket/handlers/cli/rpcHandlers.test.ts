import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import type { Server } from 'socket.io'
import { Store } from '../../../store'
import { RpcGateway, RpcTargetMissingError } from '../../../sync/rpcGateway'
import { RPC_METHODS } from '@hapi/protocol/rpcMethods'
import { RpcRegistry, rpcKey } from '../../rpcRegistry'
import type { CliSocketWithData } from '../../socketTypes'
import { registerCliHandlers } from './index'
import { registerRpcHandlers } from './rpcHandlers'

function fixture(rooms: string[], namespace: string | undefined = 'default') {
    const callbacks = new Map<string, (data: unknown) => void>()
    const socket = { id: 'socket', data: { namespace }, rooms: new Set(rooms), on: (event: string, handler: (data: unknown) => void) => callbacks.set(event, handler) }
    const registry = new RpcRegistry()
    registerRpcHandlers(socket as unknown as CliSocketWithData, {
        rpcRegistry: registry,
        sessionId: 'own',
        machineId: 'own',
        resolveSessionAccess: () => ({ ok: true, value: {} }),
        resolveMachineAccess: () => ({ ok: true, value: {} })
    })
    return { registry, trigger: (event: string, method: string) => callbacks.get(event)?.({ method }) }
}

describe('external file RPC registration', () => {
    it('requires the server-authorized machine room for both sensitive methods', () => {
        const { registry, trigger } = fixture(['machine:own'])
        for (const operation of [RPC_METHODS.PrepareExternalFile, RPC_METHODS.DecideExternalFile]) {
            trigger('rpc-register', `other:${operation}`)
            expect(registry.getSocketIdForMethod(rpcKey('machine', 'own', `other:${operation}`))).toBeNull()
            const missingRoom = fixture([])
            missingRoom.trigger('rpc-register', `own:${operation}`)
            expect(missingRoom.registry.getSocketIdForMethod(rpcKey('machine', 'own', `own:${operation}`))).toBeNull()
            trigger('rpc-register', `own:${operation}`)
            expect(registry.getSocketIdForMethod(rpcKey('machine', 'own', `own:${operation}`))).toBe('socket')
            trigger('rpc-unregister', `own:${operation}`)
            expect(registry.getSocketIdForMethod(rpcKey('machine', 'own', `own:${operation}`))).toBeNull()
        }
    })

    it('denies an unauthenticated namespace even if a room is present', () => {
        const { registry, trigger } = fixture(['machine:own'], '')
        trigger('rpc-register', `own:${RPC_METHODS.PrepareExternalFile}`)
        expect(registry.getSocketIdForMethod(rpcKey('machine', 'own', `own:${RPC_METHODS.PrepareExternalFile}`))).toBeNull()
    })

    it('leaves unrelated existing RPC registrations unchanged', () => {
        const { registry, trigger } = fixture([])
        trigger('rpc-register', 'own:readFile')
        expect(registry.getSocketIdForMethod(rpcKey('session', 'own', 'own:readFile'))).toBe('socket')
    })
})

describe('OMP model refresh RPC registration', () => {
    it('requires an authenticated session room, including for unregister', () => {
        const { registry, trigger } = fixture(['session:own'])
        trigger('rpc-register', `other:${RPC_METHODS.RefreshOmpModels}`)
        expect(registry.getSocketIdForMethod(rpcKey('session', 'own', `other:${RPC_METHODS.RefreshOmpModels}`))).toBeNull()
        const missingRoom = fixture([])
        missingRoom.trigger('rpc-register', `own:${RPC_METHODS.RefreshOmpModels}`)
        expect(missingRoom.registry.getSocketIdForMethod(rpcKey('session', 'own', `own:${RPC_METHODS.RefreshOmpModels}`))).toBeNull()
        trigger('rpc-register', `own:${RPC_METHODS.RefreshOmpModels}`)
        expect(registry.getSocketIdForMethod(rpcKey('session', 'own', `own:${RPC_METHODS.RefreshOmpModels}`))).toBe('socket')
        trigger('rpc-unregister', `own:${RPC_METHODS.RefreshOmpModels}`)
        expect(registry.getSocketIdForMethod(rpcKey('session', 'own', `own:${RPC_METHODS.RefreshOmpModels}`))).toBeNull()
        const unauthenticated = fixture(['session:own'], '')
        unauthenticated.trigger('rpc-register', `own:${RPC_METHODS.RefreshOmpModels}`)
        expect(unauthenticated.registry.getSocketIdForMethod(rpcKey('session', 'own', `own:${RPC_METHODS.RefreshOmpModels}`))).toBeNull()
    })
})


describe('rpc-register namespace access', () => {
    let store: Store
    let gateway: RpcGateway
    let connect: (id: string, namespace: string, auth: { sessionId?: string; machineId?: string }) => (event: string, data: unknown) => void

    beforeEach(() => {
        store = new Store(':memory:')
        const sockets = new Map<string, unknown>()
        const registry = new RpcRegistry()
        const io = { of: () => ({ sockets }) } as unknown as Server
        gateway = new RpcGateway(io, registry)
        connect = (id, namespace, auth) => {
            const handlers = new Map<string, (data: unknown) => void>()
            const socket = {
                id,
                data: { namespace },
                handshake: { auth },
                on: (event: string, handler: (data: unknown) => void) => handlers.set(event, handler),
                join: () => {},
                emit: () => {},
                // Answers every request with its own id, so a test can see who received it.
                timeout: () => ({ emitWithAck: async () => JSON.stringify({ success: true, content: id }) })
            }
            sockets.set(id, socket)
            registerCliHandlers(socket as unknown as CliSocketWithData, {
                io,
                store,
                rpcRegistry: registry,
                terminalRegistry: {} as never
            } as unknown as Parameters<typeof registerCliHandlers>[1])
            return (event, data) => handlers.get(event)?.(data)
        }
    })

    afterEach(() => store.close())

    const readSession = async (id: string) => (await gateway.readSessionFile(id, 'a.txt')).content
    const readMachine = async (id: string) => (await gateway.readWorkspaceFile(id, { cwd: '/', path: 'a.txt' } as never)).content

    it('ignores a registration for a session or machine of another namespace', async () => {
        const session = store.sessions.getOrCreateSession('tag', null, null, 'a')
        store.machines.getOrCreateMachine('machine-a', null, null, 'a')
        const auth = { sessionId: session.id, machineId: 'machine-a' }
        const owner = connect('socket-a', 'a', auth)
        const intruder = connect('socket-b', 'b', auth)
        const methods = [`${session.id}:readFile`, 'machine-a:workspace-read-file']

        for (const method of methods) intruder('rpc-register', { method })
        await expect(readSession(session.id)).rejects.toBeInstanceOf(RpcTargetMissingError)
        await expect(readMachine('machine-a')).rejects.toBeInstanceOf(RpcTargetMissingError)

        for (const method of methods) owner('rpc-register', { method })
        for (const method of methods) intruder('rpc-register', { method })
        expect(await readSession(session.id)).toBe('socket-a')
        expect(await readMachine('machine-a')).toBe('socket-a')
    })

    it('does not let a session created under the id of a foreign machine receive its RPCs', async () => {
        const machineId = '0b8f6a52-6d0c-4f0e-9d43-0f6a3c1f2f11'
        store.machines.getOrCreateMachine(machineId, null, null, 'a')
        // Session ids are chosen by the client.
        store.sessions.getOrCreateSession('tag', null, null, 'b', undefined, undefined, undefined, machineId)
        const method = `${machineId}:workspace-read-file`

        connect('socket-a', 'a', { machineId })('rpc-register', { method })
        connect('socket-b', 'b', { sessionId: machineId, machineId })('rpc-register', { method })
        expect(await readMachine(machineId)).toBe('socket-a')
    })

    it('does not let a machine whose id is a prefix of a foreign machine id receive its RPCs', async () => {
        // The hub accepts any machine id, also one with the method separator in it.
        store.machines.getOrCreateMachine('host:a', null, null, 'a')
        store.machines.getOrCreateMachine('host', null, null, 'b')
        const method = 'host:a:workspace-read-file'

        connect('socket-a', 'a', { machineId: 'host:a' })('rpc-register', { method })
        connect('socket-b', 'b', { machineId: 'host' })('rpc-register', { method })
        expect(await readMachine('host:a')).toBe('socket-a')
    })

    it('stops routing to a socket whose session was deleted and its id reused by another namespace', async () => {
        const session = store.sessions.getOrCreateSession('tag', null, null, 'a')
        connect('socket-a', 'a', { sessionId: session.id })('rpc-register', { method: `${session.id}:readFile` })
        expect(await readSession(session.id)).toBe('socket-a')

        store.sessions.deleteSession(session.id, 'a')
        store.sessions.getOrCreateSession('tag', null, null, 'b', undefined, undefined, undefined, session.id)
        await expect(readSession(session.id)).rejects.toBeInstanceOf(RpcTargetMissingError)
    })

    it('lets a reconnected socket of the same namespace take over', async () => {
        const machineId = 'host:a'
        store.machines.getOrCreateMachine(machineId, null, null, 'a')
        const method = `${machineId}:workspace-read-file`
        const old = connect('socket-old', 'a', { machineId })
        old('rpc-register', { method })
        connect('socket-new', 'a', { machineId })('rpc-register', { method })
        old('rpc-unregister', { method })
        expect(await readMachine(machineId)).toBe('socket-new')
    })
})
