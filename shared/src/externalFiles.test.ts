import { describe, expect, it } from 'bun:test'
import {
    PrepareExternalFileRequestSchema,
    DecideExternalFileRequestSchema,
    PrepareExternalFileRpcRequestSchema,
    DecideExternalFileRpcRequestSchema,
} from './externalFiles'

const token = '11c11111-1111-4111-8111-111111111111'

describe('external file authorization contracts', () => {
    it('does not let a browser supply the decision path or authenticated owner', () => {
        expect(DecideExternalFileRequestSchema.safeParse({ token, approve: true }).success).toBe(true)
        expect(DecideExternalFileRequestSchema.safeParse({ token, approve: true, path: '/other.pdf' }).success).toBe(false)
        expect(PrepareExternalFileRequestSchema.safeParse({ path: '/report.pdf', ownerId: 'other-user' }).success).toBe(false)
        expect(PrepareExternalFileRequestSchema.safeParse({ path: '/report.pdf', machineId: 'other-machine' }).success).toBe(false)
    })

    it('requires an explicit boolean decision and a random grant token', () => {
        for (const body of [{ token }, { token, approve: 'true' }, { token: '/report.pdf', approve: true }]) {
            expect(DecideExternalFileRequestSchema.safeParse(body).success).toBe(false)
        }
        expect(DecideExternalFileRequestSchema.safeParse({ token, approve: false }).success).toBe(true)
    })

    it('requires the hub-derived owner and session in runner requests', () => {
        expect(PrepareExternalFileRpcRequestSchema.safeParse({ path: '/report.pdf' }).success).toBe(false)
        expect(DecideExternalFileRpcRequestSchema.safeParse({ token, approve: true }).success).toBe(false)
        expect(PrepareExternalFileRpcRequestSchema.safeParse({ path: '/report.pdf', sessionId: 'session', ownerId: '["default",42]' }).success).toBe(true)
    })
})
