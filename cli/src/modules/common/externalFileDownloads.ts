import { randomUUID } from 'node:crypto'
import { constants, type BigIntStats } from 'node:fs'
import { lstat, open, readlink, realpath, type FileHandle } from 'node:fs/promises'
import { posix } from 'node:path'
import {
    DecideExternalFileRpcRequestSchema,
    PrepareExternalFileRpcRequestSchema,
    type DecideExternalFileRpcResponse,
    type ExternalFileInfo,
    type PrepareExternalFileResponse,
} from '@hapi/protocol'
import { RPC_METHODS } from '@hapi/protocol/rpcMethods'
import type { MachinePathPolicy } from '@/api/machinePathPolicy'
import type { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager'
import { getErrorMessage, rpcError } from './rpcResponses'

const CHUNK_BYTES = 512 * 1024
const MAX_OPEN_FILES = 16
const IDLE_TTL_MS = 120_000
const INVALID_APPROVAL = 'Download approval is invalid or has expired'
const CHANGED_FILE = 'File changed. Open the link again to confirm the new file'

type Download = {
    sessionId: string
    ownerId: string
    file: FileHandle
    stats: BigIntStats
    fileName: string
    size: number
    buffer?: Buffer
}

type PendingDownload = {
    download: Download
    /** Absent until approval; zero means read the first chunk. */
    offset?: number
    expiresAt: number
    timer: ReturnType<typeof setTimeout>
}

function isSafeAbsolutePath(path: string): boolean {
    // Keep approval paths unambiguous in the dialog and on the runner.
    return path.startsWith('/') && !/[\p{Cc}\p{Bidi_Control}\\]/u.test(path)
        && path.slice(1).split('/').every(part => part && part !== '.' && part !== '..')
}

function sameFileVersion(left: BigIntStats, right: BigIntStats): boolean {
    return left.dev === right.dev && left.ino === right.ino
        && left.size === right.size && left.mtimeNs === right.mtimeNs && left.ctimeNs === right.ctimeNs
}

export function registerExternalFileDownloadHandlers(
    rpc: RpcHandlerManager,
    pathPolicy: Pick<MachinePathPolicy, 'isWithinBrowseRoots'>,
): () => void {
    const pending = new Map<string, PendingDownload>()
    // A slot remains occupied during opening, pending confirmation and reading.
    let openFiles = 0
    let stopped = false

    async function release(file?: FileHandle): Promise<void> {
        try {
            await file?.close().catch(() => undefined)
        } finally {
            openFiles -= 1
        }
    }

    function grant(download: Download, offset?: number): string {
        const token = randomUUID()
        const timer = setTimeout(() => {
            pending.delete(token)
            void release(download.file)
        }, IDLE_TTL_MS).unref()
        pending.set(token, { download, offset, expiresAt: performance.now() + IDLE_TTL_MS, timer })
        return token
    }

    rpc.registerHandler<unknown, PrepareExternalFileResponse>(RPC_METHODS.PrepareExternalFile, async data => {
        const request = PrepareExternalFileRpcRequestSchema.safeParse(data)
        if (!request.success || !isSafeAbsolutePath(request.data.path)) {
            return rpcError('Expected an absolute local file path without traversal')
        }
        if (stopped) return rpcError('Runner is shutting down')
        if (process.platform !== 'linux' || !constants.O_NOFOLLOW || !constants.O_NONBLOCK) {
            return rpcError('External file downloads are unavailable on this platform')
        }
        if (openFiles >= MAX_OPEN_FILES) return rpcError('Too many external file downloads are pending')

        openFiles += 1
        let opened: FileHandle | undefined
        let pendingConfirmation = false
        try {
            const { path: requestedPath, ownerId, sessionId } = request.data
            const path = await realpath(requestedPath)
            if (!isSafeAbsolutePath(path) || !pathPolicy.isWithinBrowseRoots(path)) {
                return rpcError('File is outside the runner’s allowed directories')
            }
            const beforeOpen = await lstat(path, { bigint: true })
            if (!beforeOpen.isFile()) return rpcError('Only regular files can be downloaded')
            if (beforeOpen.size > Number.MAX_SAFE_INTEGER) return rpcError('File size exceeds the safe integer range')

            opened = await open(path, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW)
            const stats = await opened.stat({ bigint: true })
            const atPath = await lstat(path, { bigint: true })
            // Linux's descriptor path also detects a parent directory swapped
            // during open, even if the new path already points back by lstat.
            const openedPath = await readlink(`/proc/self/fd/${opened.fd}`)
            if (openedPath !== path || !stats.isFile() || !atPath.isFile()
                || !sameFileVersion(stats, beforeOpen) || !sameFileVersion(stats, atPath)) {
                return rpcError(CHANGED_FILE)
            }
            if (stopped) return rpcError('Runner is shutting down')

            const fileName = posix.basename(path)
            const size = Number(stats.size)
            const info: ExternalFileInfo = {
                token: grant({ sessionId, ownerId, file: opened, stats, fileName, size }),
                requestedPath,
                path,
                fileName,
                size,
                modified: Number(stats.mtimeMs),
                expiresAt: Date.now() + IDLE_TTL_MS,
            }
            pendingConfirmation = true
            return { success: true, file: info }
        } catch (error) {
            return rpcError(getErrorMessage(error, 'Could not open external file'))
        } finally {
            // The grant owns the descriptor only after prepare succeeds.
            if (!pendingConfirmation) await release(opened)
        }
    })

    rpc.registerHandler<unknown, DecideExternalFileRpcResponse>(RPC_METHODS.DecideExternalFile, async data => {
        const request = DecideExternalFileRpcRequestSchema.safeParse(data)
        if (!request.success) return rpcError('Invalid download decision')
        const { token, sessionId, ownerId, approve } = request.data
        const entry = pending.get(token)
        if (!entry || entry.download.sessionId !== sessionId || entry.download.ownerId !== ownerId) {
            return rpcError(INVALID_APPROVAL)
        }
        // Consume before any await. Only a fresh grant can retain the descriptor.
        pending.delete(token)
        clearTimeout(entry.timer)
        const { download, offset } = entry
        let nextToken: string | undefined
        try {
            if (performance.now() >= entry.expiresAt) return rpcError(INVALID_APPROVAL)
            if (!approve) return { success: true, cancelled: true }

            const { file, stats, fileName, size } = download
            if (!sameFileVersion(stats, await file.stat({ bigint: true }))) return rpcError(CHANGED_FILE)
            if (stopped) return rpcError('Runner is shutting down')
            if (offset === undefined) {
                nextToken = grant(download, 0)
                return { success: true, fileName, size, nextToken }
            }

            const length = Math.min(CHUNK_BYTES, size - offset)
            const bytes = download.buffer ??= Buffer.allocUnsafe(length)
            for (let filled = 0; filled < length;) {
                const { bytesRead } = await file.read(bytes, filled, length - filled, offset + filled)
                if (bytesRead === 0) return rpcError(CHANGED_FILE)
                filled += bytesRead
            }
            if (!sameFileVersion(stats, await file.stat({ bigint: true }))) return rpcError(CHANGED_FILE)
            if (stopped) return rpcError('Runner is shutting down')
            const content = bytes.toString('base64', 0, length)
            if (offset + length === size) return { success: true, content }
            nextToken = grant(download, offset + length)
            return { success: true, content, nextToken }
        } catch (error) {
            return rpcError(getErrorMessage(error, 'Could not read external file'))
        } finally {
            if (!nextToken) await release(download.file)
        }
    })

    return () => {
        stopped = true
        for (const { timer, download } of pending.values()) {
            clearTimeout(timer)
            void release(download.file)
        }
        pending.clear()
    }
}
