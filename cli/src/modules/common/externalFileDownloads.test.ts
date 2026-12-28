import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, realpath, rm, symlink, truncate, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { DecideExternalFileRpcResponse, PrepareExternalFileResponse } from '@hapi/protocol'
import { RPC_METHODS } from '@hapi/protocol/rpcMethods'
import { MachinePathPolicy } from '@/api/machinePathPolicy'
import { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager'
import { registerExternalFileDownloadHandlers } from './externalFileDownloads'
import { registerFileHandlers } from './handlers/files'

const owner = { sessionId: 'session-1', ownerId: '["default",7]' }
const fileName = 'report.pdf'
const original = Buffer.from('%PDF-1.7\nExternal artifact')
const chunkBytes = 512 * 1024

describe.skipIf(process.platform !== 'linux')('external file download RPCs', () => {
    let root: string
    let workspace: string
    let externalFile: string
    let rpc: RpcHandlerManager
    let stop: () => void

    async function call<T>(method: string, params: unknown): Promise<T> {
        const response = await rpc.handleRequest({ method: `scope:${method}`, params: JSON.stringify(params) })
        return JSON.parse(response) as T
    }

    function prepare(path = externalFile) {
        return call<PrepareExternalFileResponse>(RPC_METHODS.PrepareExternalFile, { ...owner, path })
    }

    function decide(token: string, approve = true, overrides = {}) {
        return call<DecideExternalFileRpcResponse>(RPC_METHODS.DecideExternalFile, { ...owner, token, approve, ...overrides })
    }

    async function approve(token: string) {
        const result = await decide(token)
        if (!result.success) throw new Error(result.error)
        if (!('fileName' in result)) throw new Error('Expected download metadata')
        return result
    }

    async function readMore(token: string) {
        const result = await decide(token)
        if (!result.success) throw new Error(result.error)
        if (!('content' in result) || !result.nextToken) throw new Error('Expected a non-final chunk')
        return { content: result.content, nextToken: result.nextToken }
    }

    function approvedFile(result: PrepareExternalFileResponse) {
        if (!result.success) throw new Error(result.error)
        return result.file
    }

    beforeEach(async () => {
        root = await realpath(await mkdtemp(join(tmpdir(), 'hapi-external-file-')))
        workspace = join(root, 'workspace')
        await mkdir(workspace)
        externalFile = join(root, fileName)
        await writeFile(externalFile, original)
        await writeFile(join(workspace, fileName), 'same name, different content')
        rpc = new RpcHandlerManager({ scopePrefix: 'scope' })
        stop = registerExternalFileDownloadHandlers(rpc, new MachinePathPolicy({ workspaceRoots: [root] }))
    })

    afterEach(async () => {
        stop()
        vi.useRealTimers()
        await rm(root, { force: true, recursive: true })
    })

    it('serves the external original after one approval while the ordinary workspace read stays confined', async () => {
        registerFileHandlers(rpc, workspace)
        expect(await call(RPC_METHODS.ReadFile, { path: externalFile })).toMatchObject({ success: false })

        const result = await prepare()
        expect(result).not.toHaveProperty('content')
        const file = approvedFile(result)
        expect(file).toMatchObject({ requestedPath: externalFile, path: externalFile, fileName, size: original.length })
        expect(file.expiresAt).toBeGreaterThan(Date.now())
        const [grant, replay] = await Promise.all([approve(file.token), decide(file.token)])
        expect(grant).toEqual({ success: true, fileName, size: original.length, nextToken: expect.any(String) })
        expect(grant.nextToken).not.toBe(file.token)
        expect(replay).toEqual({ success: false, error: 'Download approval is invalid or has expired' })
        const responses = await Promise.all([decide(grant.nextToken), decide(grant.nextToken)])
        expect(responses).toContainEqual({ success: true, content: original.toString('base64') })
        expect(responses).toContainEqual(replay)
    })

    it('streams every byte above 25 MiB in bounded, single-use chunks with a short tail', async () => {
        function* blocks() {
            const block = Buffer.alloc(chunkBytes)
            for (let i = 0; i < 50; i++) yield block.fill(i)
            yield original
        }
        await writeFile(externalFile, blocks())
        const file = approvedFile(await prepare())
        const grant = await approve(file.token)
        expect(grant.size).toBe(25 * 1024 * 1024 + original.length)
        let token = grant.nextToken
        for (const expected of blocks()) {
            if (expected === original) {
                expect(await decide(token)).toEqual({ success: true, content: original.toString('base64') })
            } else {
                const chunk = await readMore(token)
                expect(Buffer.from(chunk.content, 'base64').equals(expected)).toBe(true)
                expect(await decide(token)).toMatchObject({ success: false })
                token = chunk.nextToken
            }
        }
        expect(await decide(token)).toMatchObject({ success: false })
    })

    it('returns a final empty chunk for a zero-byte file', async () => {
        await truncate(externalFile, 0)
        const grant = await approve(approvedFile(await prepare()).token)
        expect(grant.size).toBe(0)
        expect(await decide(grant.nextToken)).toEqual({ success: true, content: '' })
        expect(await decide(grant.nextToken)).toMatchObject({ success: false })
    })

    it('binds the approval to the session and owner and rejects attempts to change the requested file', async () => {
        const { token } = approvedFile(await prepare())
        expect(await decide(token, true, { sessionId: 'session-2' })).toMatchObject({ success: false })
        expect(await decide(token, true, { ownerId: '["another-namespace",7]' })).toMatchObject({ success: false })
        expect(await decide(token, true, { ownerId: '["default",8]' })).toMatchObject({ success: false })
        expect(await decide(token, true, { path: join(workspace, fileName) })).toMatchObject({ success: false })
        const { nextToken } = await approve(token)
        expect(await decide(nextToken, true, { sessionId: 'session-2' })).toMatchObject({ success: false })
        expect(await decide(nextToken, false, { ownerId: '["default",8]' })).toMatchObject({ success: false })
        expect(await decide(nextToken)).toEqual({ success: true, content: original.toString('base64') })
    })

    it('invalidates cancelled and expired approvals', async () => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date', 'performance'] })
        const cancelled = approvedFile(await prepare())
        expect(await decide(cancelled.token, false)).toEqual({ success: true, cancelled: true })
        expect(await decide(cancelled.token)).toMatchObject({ success: false })

        const expired = approvedFile(await prepare())
        await vi.advanceTimersByTimeAsync(expired.expiresAt - Date.now())
        expect(await decide(expired.token)).toMatchObject({ success: false })
        expect((await prepare()).success).toBe(true)
    })

    it('refreshes the idle deadline after approval and each chunk, then expires an idle stream', async () => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date', 'performance'] })
        await truncate(externalFile, 3 * chunkBytes)
        const file = approvedFile(await prepare())
        const ttl = file.expiresAt - Date.now()
        await vi.advanceTimersByTimeAsync(ttl - 1)
        const grant = await approve(file.token)
        await vi.advanceTimersByTimeAsync(ttl - 1)
        const first = await readMore(grant.nextToken)
        await vi.advanceTimersByTimeAsync(ttl - 1)
        const second = await readMore(first.nextToken)
        await vi.advanceTimersByTimeAsync(ttl)
        expect(await decide(second.nextToken)).toMatchObject({ success: false, error: expect.stringContaining('expired') })
    })

    it('cancels a stream between chunks without allowing a replay', async () => {
        await truncate(externalFile, chunkBytes + 1)
        const grant = await approve(approvedFile(await prepare()).token)
        const first = await readMore(grant.nextToken)
        expect(await decide(first.nextToken, false)).toEqual({ success: true, cancelled: true })
        expect(await decide(first.nextToken)).toMatchObject({ success: false })
    })

    it('bounds simultaneous open requests and makes cancelled slots available again', async () => {
        const results = await Promise.all(Array.from({ length: 17 }, () => prepare()))
        const successful = results.filter(result => result.success)
        expect(successful).toHaveLength(16)
        expect(results).toContainEqual({ success: false, error: 'Too many external file downloads are pending' })
        expect(await decide(successful[0]!.file.token, false)).toEqual({ success: true, cancelled: true })
        expect((await prepare()).success).toBe(true)
    })

    it('rejects direct and symlink access beyond the runner’s configured roots', async () => {
        stop()
        stop = registerExternalFileDownloadHandlers(rpc, new MachinePathPolicy({ workspaceRoots: [workspace] }))
        const link = join(workspace, 'foreign.pdf')
        await symlink(externalFile, link)
        const denial = { success: false, error: 'File is outside the runner’s allowed directories' }
        expect(await prepare(externalFile)).toEqual(denial)
        expect(await prepare(link)).toEqual(denial)
    })

    it('pins the displayed target even when the original symlink is changed before confirmation', async () => {
        const link = join(workspace, 'linked.pdf')
        await symlink(externalFile, link)
        const file = approvedFile(await prepare(link))
        expect(file).toMatchObject({ requestedPath: link, path: externalFile })
        await unlink(link)
        await symlink(join(workspace, fileName), link)
        const { nextToken } = await approve(file.token)
        expect(await decide(nextToken)).toEqual({ success: true, content: original.toString('base64') })
    })

    it('requires a new confirmation when the file itself changes', async () => {
        const file = approvedFile(await prepare())
        await writeFile(externalFile, Buffer.alloc(original.length, 0x41))
        expect(await decide(file.token)).toMatchObject({ success: false, error: expect.stringContaining('File changed') })
        expect(await decide(file.token)).toMatchObject({ success: false, error: expect.stringContaining('expired') })
    })

    it('stops a stream if the file changes between chunks', async () => {
        await truncate(externalFile, chunkBytes + 1)
        const grant = await approve(approvedFile(await prepare()).token)
        const first = await readMore(grant.nextToken)
        await truncate(externalFile, chunkBytes + 2)
        expect(await decide(first.nextToken)).toMatchObject({ success: false, error: expect.stringContaining('File changed') })
        expect(await decide(first.nextToken)).toMatchObject({ success: false, error: expect.stringContaining('expired') })
    })

    it('rejects malformed and special-file requests', async () => {
        const fifo = join(root, 'pipe')
        execFileSync('mkfifo', [fifo])
        for (const path of ['report.pdf', `${workspace}/../report.pdf`, `${workspace}/\u0000.pdf`, `${workspace}/\u202e.pdf`]) {
            expect(await prepare(path)).toMatchObject({ success: false, error: expect.stringContaining('absolute local file') })
        }
        for (const path of [fifo, workspace]) {
            expect(await prepare(path)).toMatchObject({ success: false, error: expect.stringContaining('regular files') })
        }
    })

    it('revokes pending confirmations, continuations and in-flight reads when the runner shuts down', async () => {
        const { token } = approvedFile(await prepare())
        const pending = await approve(approvedFile(await prepare()).token)
        const active = await approve(approvedFile(await prepare()).token)
        const reading = decide(active.nextToken)
        stop()
        expect(await reading).toMatchObject({ success: false, error: expect.stringContaining('shutting down') })
        expect(await decide(pending.nextToken)).toMatchObject({ success: false })
        expect(await decide(token)).toMatchObject({ success: false })
        expect(await prepare()).toMatchObject({ success: false, error: expect.stringContaining('shutting down') })
    })
})
