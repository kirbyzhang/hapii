import { z } from 'zod';

// Oh My Pi RPC v2 transports one UTF-8 JSON object in consecutive base64
// chunks. Match the native decoder limits to bound memory and chunk count.
const FRAME_BYTES = 1024 * 1024;
const MAX_REASSEMBLED_BYTES = 64 * FRAME_BYTES;
const CHUNK_BYTES = 256 * 1024;
const MAX_CHUNKS = MAX_REASSEMBLED_BYTES / CHUNK_BYTES;
const MAX_ENCODED_CHUNK = Math.ceil(CHUNK_BYTES / 3) * 4;

const chunkSchema = z.object({
    chunkId: z.string().min(1).max(128),
    index: z.number().int().min(0).max(MAX_CHUNKS - 1),
    count: z.number().int().min(2).max(MAX_CHUNKS),
    byteLength: z.number().int().min(FRAME_BYTES).max(MAX_REASSEMBLED_BYTES),
    data: z.string().min(1).max(MAX_ENCODED_CHUNK),
});

type PendingFrame = {
    chunkId: string;
    count: number;
    byteLength: number;
    chunks: Buffer[];
    receivedBytes: number;
};

export class OmpRpcFrameDecoder {
    private pending: PendingFrame | undefined;

    push(frame: unknown, chunkingEnabled: boolean): unknown {
        if (!frame || typeof frame !== 'object' || !('type' in frame) || frame.type !== 'rpc_chunk') {
            if (this.pending) throw new Error('RPC chunk sequence interrupted');
            return frame;
        }
        if (!chunkingEnabled) throw new Error('RPC chunk received before protocol negotiation');

        const parsed = chunkSchema.safeParse(frame);
        if (!parsed.success || parsed.data.index >= parsed.data.count) throw new Error('Invalid RPC chunk metadata');
        const { chunkId, index, count, byteLength, data } = parsed.data;
        const pending = this.pending ?? { chunkId, count, byteLength, chunks: [], receivedBytes: 0 };
        if (pending.chunkId !== chunkId || pending.count !== count || pending.byteLength !== byteLength
            || pending.chunks.length !== index) {
            throw new Error('RPC chunk sequence mismatch');
        }
        const chunk = Buffer.from(data, 'base64');
        if (chunk.length === 0 || chunk.length > CHUNK_BYTES || chunk.toString('base64') !== data) {
            throw new Error('Invalid RPC chunk payload');
        }
        pending.receivedBytes += chunk.length;
        if (pending.receivedBytes > byteLength) throw new Error('RPC chunks exceed the declared byte length');
        pending.chunks.push(chunk);
        if (pending.chunks.length < count) {
            this.pending = pending;
            return undefined;
        }
        this.pending = undefined;
        if (pending.receivedBytes !== byteLength) throw new Error('RPC chunks do not match the declared byte length');

        try {
            const text = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(pending.chunks, byteLength));
            const result: unknown = JSON.parse(text);
            if (!result || typeof result !== 'object' || !('type' in result)
                || typeof result.type !== 'string' || result.type === 'rpc_chunk') {
                throw new Error('Invalid RPC frame');
            }
            return result;
        } catch {
            throw new Error('Reassembled RPC frame is not a valid JSON event');
        }
    }

    reset(): void {
        this.pending = undefined;
    }
}
