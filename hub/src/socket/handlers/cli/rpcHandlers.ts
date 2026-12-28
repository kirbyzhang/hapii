import { z } from 'zod'
import { RPC_METHODS } from '@hapi/protocol/rpcMethods'
import { rpcKey, type RpcRegistry } from '../../rpcRegistry'
import type { CliSocketWithData } from '../../socketTypes'
import type { AccessResult } from './types'

const rpcRegisterSchema = z.object({
    method: z.string().min(1)
})

const rpcUnregisterSchema = z.object({
    method: z.string().min(1)
})

export type RpcHandlersDeps = {
    rpcRegistry: RpcRegistry
    /** Session and machine the socket connected for, from its handshake. */
    sessionId: string | null
    machineId: string | null
    resolveSessionAccess: (sessionId: string) => AccessResult<unknown>
    resolveMachineAccess: (machineId: string) => AccessResult<unknown>
}

export function registerRpcHandlers(socket: CliSocketWithData, deps: RpcHandlersDeps): void {
    const { rpcRegistry, sessionId, machineId, resolveSessionAccess, resolveMachineAccess } = deps

    const canRegister = (method: string): boolean => {
        const separator = method.lastIndexOf(':')
        const operation = method.slice(separator + 1)
        if (operation === RPC_METHODS.RefreshOmpModels) {
            return sessionId !== null && method.slice(0, separator) === sessionId && separator > 0 && typeof socket.data.namespace === 'string' && socket.data.namespace.length > 0
                && socket.rooms.has(`session:${sessionId}`)
        }
        if (operation !== RPC_METHODS.PrepareExternalFile && operation !== RPC_METHODS.DecideExternalFile) return true
        return machineId !== null && method.slice(0, separator) === machineId && separator > 0 && typeof socket.data.namespace === 'string' && socket.data.namespace.length > 0
            && socket.rooms.has(`machine:${machineId}`)
    }
    socket.on('rpc-register', (data: unknown) => {
        const parsed = rpcRegisterSchema.safeParse(data)
        if (!parsed.success || !canRegister(parsed.data.method)) {
            return
        }
        // The CLI connects only after the hub has the row, so an unknown target is refused too.
        const { method } = parsed.data
        if (sessionId) {
            rpcRegistry.register(socket, rpcKey('session', sessionId, method), () => resolveSessionAccess(sessionId).ok)
        }
        if (machineId) {
            rpcRegistry.register(socket, rpcKey('machine', machineId, method), () => resolveMachineAccess(machineId).ok)
        }
    })

    socket.on('rpc-unregister', (data: unknown) => {
        const parsed = rpcUnregisterSchema.safeParse(data)
        if (!parsed.success || !canRegister(parsed.data.method)) {
            return
        }
        const { method } = parsed.data
        if (sessionId) {
            rpcRegistry.unregister(socket, rpcKey('session', sessionId, method))
        }
        if (machineId) {
            rpcRegistry.unregister(socket, rpcKey('machine', machineId, method))
        }
    })
}
