import { z } from 'zod'

export const PrepareExternalFileRequestSchema = z.object({
    path: z.string().min(1).max(8192),
}).strict()

export const DecideExternalFileRequestSchema = z.object({
    token: z.string().uuid(),
    approve: z.boolean(),
}).strict()

const externalFileOwner = z.object({
    sessionId: z.string().min(1),
    /** Derived by the hub from the authenticated namespace and user id. */
    ownerId: z.string().min(1),
}).strict()

export const PrepareExternalFileRpcRequestSchema = externalFileOwner.extend(PrepareExternalFileRequestSchema.shape)
export const DecideExternalFileRpcRequestSchema = externalFileOwner.extend(DecideExternalFileRequestSchema.shape)

export type PrepareExternalFileRequest = z.infer<typeof PrepareExternalFileRequestSchema>
export type DecideExternalFileRequest = z.infer<typeof DecideExternalFileRequestSchema>
export type PrepareExternalFileRpcRequest = z.infer<typeof PrepareExternalFileRpcRequestSchema>
export type DecideExternalFileRpcRequest = z.infer<typeof DecideExternalFileRpcRequestSchema>

export type ExternalFileInfo = {
    token: string
    requestedPath: string
    /** Canonical path identifying the opened file that will be downloaded. */
    path: string
    fileName: string
    size: number
    modified: number
    expiresAt: number
}

export type ExternalFileFailure = { success: false; error: string }
export type PrepareExternalFileResponse =
    | { success: true; file: ExternalFileInfo; machineId?: string; machineName?: string }
    | ExternalFileFailure
export type DecideExternalFileResponse =
    | { success: true; cancelled: true }
    | { success: true; ticket: string; fileName: string; size: number }
    | ExternalFileFailure

/** Runner continuations are single-use and never leave the hub. */
export type DecideExternalFileRpcResponse =
    | { success: true; cancelled: true }
    | { success: true; fileName: string; size: number; nextToken: string }
    | { success: true; content: string; nextToken?: string }
    | ExternalFileFailure
