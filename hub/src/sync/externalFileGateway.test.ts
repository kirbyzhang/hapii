import { describe, expect, it, mock } from 'bun:test'
import type { Server, Socket } from 'socket.io'
import { RPC_METHODS } from '@hapi/protocol/rpcMethods'
import { RpcRegistry, rpcKey } from '../socket/rpcRegistry'
import { RpcGateway } from './rpcGateway'

const request = { sessionId: 'session', ownerId: '["default",42]', path: '/mnt/data/report.pdf' }

describe('external file RPC socket identity', () => {
    function fixture(namespace: string, rooms: string[]) {
        const emit = mock(async () => JSON.stringify({ success: false, error: 'test' }))
        const socket = { id: 'socket', data: { namespace }, rooms: new Set(rooms), timeout: () => ({ emitWithAck: emit }) }
        const registry = new RpcRegistry()
        // Even a scoped registration with access must match the authenticated socket.
        for (const operation of [RPC_METHODS.PrepareExternalFile, RPC_METHODS.DecideExternalFile]) {
            registry.register(socket as unknown as Socket, rpcKey('machine', 'original', `original:${operation}`), () => true)
        }
        const io = { of: () => ({ sockets: new Map([['socket', socket]]) }) } as unknown as Server
        return { gateway: new RpcGateway(io, registry), emit }
    }

    it.each([
        ['other', ['machine:original']],
        ['default', ['machine:other']],
        ['default', []],
    ] as Array<[string, string[]]>)('does not send paths or tokens to a wrong target (%s)', async (namespace, rooms) => {
        const { gateway, emit } = fixture(namespace, rooms)
        await expect(gateway.prepareExternalFile('original', request, 'default')).rejects.toThrow('authenticated session runner')
        await expect(gateway.decideExternalFile('original', { sessionId: 'session', ownerId: '["default",42]', token: 'token', approve: true }, 'default'))
            .rejects.toThrow('authenticated session runner')
        expect(emit).not.toHaveBeenCalled()
    })

    it('sends both operations only to the same authorized namespace and machine room', async () => {
        const { gateway, emit } = fixture('default', ['machine:original'])
        await gateway.prepareExternalFile('original', request, 'default')
        expect(emit).toHaveBeenLastCalledWith('rpc-request', { method: `original:${RPC_METHODS.PrepareExternalFile}`, params: JSON.stringify(request) })
        const decision = { sessionId: 'session', ownerId: '["default",42]', token: 'token', approve: false }
        await gateway.decideExternalFile('original', decision, 'default')
        expect(emit).toHaveBeenLastCalledWith('rpc-request', { method: `original:${RPC_METHODS.DecideExternalFile}`, params: JSON.stringify(decision) })
    })
})
