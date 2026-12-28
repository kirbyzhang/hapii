import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { logger } from '@/ui/logger';
import { JsonLineParser } from '@/utils/jsonLineParser';
import { OmpRpcFrameDecoder } from './ompRpcFrames';
import { PiAgentEventSchema } from './schemas';
import type { PiAgentEvent, PiRpcCommand } from './types';

export interface PiTransportOptions {
    command: string;
    args: string[];
    cwd: string;
    env?: NodeJS.ProcessEnv;
    dialect?: 'pi' | 'omp';
}

type TransportEvent = { type: string; [key: string]: unknown };
const OMP_NEGOTIATION_ID = 'hapi:omp-rpc-v2';

function normalizeOmpCommands(commands: unknown): unknown[] {
    if (!Array.isArray(commands)) return [];
    return commands.flatMap((command: unknown) => {
        if (!command || typeof command !== 'object' || !('source' in command)) return [];
        switch (command.source) {
            case 'extension':
            case 'prompt':
            case 'skill':
                return [command];
            case 'custom':
            case 'mcp_prompt':
            case 'file':
                return [{ ...command, source: 'prompt' }];
            case 'builtin':
                // This builtin runs in OMP RPC and its text output is relayed.
                return 'name' in command && command.name === 'fast' ? [{ ...command, source: 'extension' }] : [];
            default:
                // HAPI supplies its own RPC-safe builtins. Pi's parser treats
                // an unknown source as a skill, so don't pass it through.
                return [];
        }
    });
}

export class PiTransport extends JsonLineParser {
    private process: ChildProcessWithoutNullStreams | null = null;
    private eventHandler: ((event: PiAgentEvent) => void) | null = null;
    private closeHandler: ((code: number | null, signal: string | null) => void) | null = null;
    private errorHandler: ((error: Error) => void) | null = null;
    private killed = false;
    private started = false;
    private exited = false;
    private closeReported = false;
    private readonly options: PiTransportOptions;
    private readonly ompFrames?: OmpRpcFrameDecoder;
    private ompChunkingEnabled = false;
    private ompProtocolFailed = false;
    private modelRefreshReady = false;
    private modelRefresh?: {
        id: string;
        promise: Promise<void>;
        resolve: () => void;
        reject: (error: Error) => void;
        timer: ReturnType<typeof setTimeout>;
    };

    constructor(options: PiTransportOptions) {
        super();
        this.options = options;
        if (options.dialect === 'omp') this.ompFrames = new OmpRpcFrameDecoder();
    }

    start(): void {
        if (this.started) {
            logger.warn('[pi] PiTransport.start() called twice — ignoring');
            return;
        }
        this.started = true;

        logger.debug(`[pi] Starting Pi process: ${this.options.command} ${this.options.args.join(' ')}`);

        this.process = spawn(this.options.command, this.options.args, {
            cwd: this.options.cwd,
            stdio: this.options.dialect === 'omp' ? ['pipe', 'pipe', 'pipe', 'ipc'] : ['pipe', 'pipe', 'pipe'],
            serialization: 'json',
            env: this.options.env
        }) as ChildProcessWithoutNullStreams;

        this.process.stdout.setEncoding('utf8');
        if (this.options.dialect === 'omp') {
            this.process.on('message', (message: unknown) => {
                if (!message || typeof message !== 'object') return;
                const frame = message as Record<string, unknown>;
                if (frame.type === 'hapi:omp:model-refresh-ready') {
                    this.modelRefreshReady = true;
                } else if (frame.type === 'hapi:omp:model-refresh-result' && frame.id === this.modelRefresh?.id) {
                    this.finishModelRefresh(frame.success === true ? undefined : new Error(
                        typeof frame.error === 'string' ? frame.error : 'Oh My Pi model refresh failed',
                    ));
                }
            });
            this.process.on('disconnect', () => {
                this.modelRefreshReady = false;
                this.finishModelRefresh(new Error('Oh My Pi model refresh channel disconnected'));
            });
        }
        this.process.stdout.on('data', (chunk: string) => this.feed(chunk));
        this.process.stdout.on('end', () => {
            // stdout can end before ChildProcess emits `close`. Do not publish a
            // synthetic close here: doing so loses the real exit code and used to
            // invoke lifecycle cleanup twice. `close` below is the one authority.
            logger.debug('[pi] stdout ended; awaiting process close for exit status');
        });

        this.process.stderr.setEncoding('utf8');
        this.process.stderr.on('data', (chunk: string) => {
            logger.debug(`[pi][stderr] ${chunk.toString().trim()}`);
        });

        this.process.on('close', (code, signal) => {
            logger.debug(`[pi] Process exited (code=${code}, signal=${signal})`);
            this.exited = true;
            this.finishModelRefresh(new Error('Oh My Pi exited during model refresh'));
            this.ompFrames?.reset();
            if (this.closeReported) return;
            this.closeReported = true;
            this.closeHandler?.(code, signal);
        });

        this.process.on('error', (err) => {
            this.finishModelRefresh(new Error('Oh My Pi model refresh channel failed'));
            const nodeErr = err as NodeJS.ErrnoException;
            const agent = this.options.dialect === 'omp' ? 'Oh My Pi (omp)' : 'Pi';
            if (nodeErr.code === 'ENOENT') {
                this.errorHandler?.(new Error(
                    `${agent} was not found on PATH. Please install ${agent} and retry.`
                ));
            } else {
                this.errorHandler?.(new Error(
                    `Failed to start ${agent}: ${nodeErr.message}`
                ));
            }
        });

        if (this.ompFrames) {
            // Stdin is ordered. Ask for v2 before runPi sends any requests,
            // including the initial reads. An older OMP can reject the command
            // and continue handling the rest over v1.
            this.write({ id: OMP_NEGOTIATION_ID, type: 'negotiate_protocol', protocolVersion: 2 });
        }
    }

    send(message: PiRpcCommand): void {
        const command = this.ompFrames && message.type === 'get_commands'
            ? { ...message, type: 'get_available_commands' }
            : message;
        this.write(command);
    }

    /** A private control channel keeps model discovery out of the chat/prompt
     * protocol. Never fall back to a prompt when an extension is unavailable. */
    refreshOmpModels(): Promise<void> {
        if (this.modelRefresh) return this.modelRefresh.promise;
        if (!this.process?.connected || !this.modelRefreshReady || this.killed || this.exited) {
            return Promise.reject(new Error('Oh My Pi model refresh is unavailable. Reopen this session to load the updated integration.'));
        }
        const id = randomUUID();
        let resolve!: () => void;
        let reject!: (error: Error) => void;
        const promise = new Promise<void>((success, failure) => { resolve = success; reject = failure; });
        const timer = setTimeout(() => this.finishModelRefresh(new Error('Oh My Pi model refresh timed out')), 18_000);
        this.modelRefresh = { id, promise, resolve, reject, timer };
        try {
            this.process.send({ type: 'hapi:omp:refresh-models', id }, (error: Error | null) => {
                if (error && this.modelRefresh?.id === id) this.finishModelRefresh(error);
            });
        } catch (error) {
            this.finishModelRefresh(error instanceof Error ? error : new Error('Failed to request Oh My Pi model refresh'));
        }
        return promise;
    }

    private finishModelRefresh(error?: Error): void {
        const pending = this.modelRefresh;
        if (!pending) return;
        this.modelRefresh = undefined;
        clearTimeout(pending.timer);
        if (error) pending.reject(error);
        else pending.resolve();
    }

    private write(command: object): void {
        if (!this.process || this.killed || this.exited || this.ompProtocolFailed
            || this.process.stdin.destroyed || this.process.stdin.writableEnded) {
            logger.debug('[pi] Dropping message: transport not running');
            return;
        }
        try {
            this.process.stdin.write(JSON.stringify(command) + '\n');
        } catch (err) {
            const nodeErr = err as NodeJS.ErrnoException;
            if (nodeErr.code === 'EPIPE') {
                logger.debug('[pi] EPIPE on write — process likely exited');
            } else {
                throw err;
            }
        }
    }

    onEvent(handler: (event: PiAgentEvent) => void): void {
        this.eventHandler = handler;
    }

    onClose(handler: (code: number | null, signal: string | null) => void): void {
        this.closeHandler = handler;
    }

    onError(handler: (error: Error) => void): void {
        this.errorHandler = handler;
    }

    kill(): void {
        if (!this.process || this.killed) return;
        this.killed = true;
        this.finishModelRefresh(new Error('Oh My Pi stopped during model refresh'));
        this.process.kill('SIGTERM');
    }

    private normalizeOmpEvent(event: TransportEvent): TransportEvent | null {
        switch (event.type) {
            case 'agent_end':
                // OMP can yield and later wake for background work. Only
                // session_settled can release HAPI's agent prompt queue.
                return { ...event, willRetry: true };
            case 'session_settled':
                return { type: 'agent_settled' };
            case 'session_info_update':
                return typeof event.title === 'string'
                    ? { type: 'session_info_changed', name: event.title }
                    : null;
            case 'available_commands_update':
                // Unsolicited updates have no id and cannot resolve a request.
                return { type: 'response', command: 'get_commands', success: true,
                    data: { commands: normalizeOmpCommands(event.commands) } };
            case 'response': {
                if (event.command !== 'get_available_commands') return event;
                if (event.success !== true) return { ...event, command: 'get_commands' };
                const data = event.data;
                const commands = data && typeof data === 'object' && 'commands' in data ? data.commands : undefined;
                return { ...event, command: 'get_commands', data: { commands: normalizeOmpCommands(commands) } };
            }
            case 'extension_ui_request':
                if (event.method === 'ask'
                    || (event.method === 'input' && event.secret === true)
                    || (event.method === 'select' && event.selectionMarker === 'checkbox')) {
                    // This bridge handles native forms, ordinary dialogs and
                    // single selections. Secret and incompatible dialogs are canceled.
                    if (typeof event.id === 'string' && event.id.length > 0) {
                        this.send({ type: 'extension_ui_response', id: event.id, cancelled: true });
                    }
                    return null;
                }
                if (event.method === 'open_url') return null;
                return event;
            case 'tool_execution_start':
            case 'tool_execution_update':
            case 'tool_execution_end':
                // The structured form is the public representation of the
                // native ask. Its tool frames may contain HTML and hidden data.
                return event.toolName === 'ask' ? null : event;
            default:
                return event;
        }
    }

    protected handleLine(line: string): void {
        if (this.ompProtocolFailed) return;
        let frame: unknown;
        try {
            frame = JSON.parse(line);
        } catch {
            // Still pass a malformed OMP line to the decoder so it can reject
            // an interrupted sequence instead of silently resuming it.
            logger.debug(this.ompFrames ? '[pi] Skipping malformed Oh My Pi frame'
                : `[pi] Skipping malformed JSON: ${line.slice(0, 100)}`);
        }
        if (this.ompFrames) {
            try {
                frame = this.ompFrames.push(frame, this.ompChunkingEnabled);
            } catch (error) {
                this.ompProtocolFailed = true;
                this.ompFrames.reset();
                const failure = new Error(`Oh My Pi RPC transport failed: ${(error as Error).message}`);
                if (this.errorHandler) this.errorHandler(failure);
                else this.kill();
                return;
            }
        }
        const result = PiAgentEventSchema.safeParse(frame);
        if (!result.success) return;
        if (this.ompFrames && result.data.type === 'response') {
            const { id, command, success, data } = result.data;
            if (id === OMP_NEGOTIATION_ID) {
                this.ompChunkingEnabled = command === 'negotiate_protocol' && success === true
                    && !!data && typeof data === 'object' && 'protocolVersion' in data && data.protocolVersion === 2;
                logger.debug(`[pi] Oh My Pi RPC protocol v${this.ompChunkingEnabled ? 2 : 1}`);
                return;
            }
            // Older OMP versions omit the id when rejecting an unknown command.
            if (id === undefined && command === 'negotiate_protocol' && success === false) return;
        }
        try {
            const event = this.ompFrames ? this.normalizeOmpEvent(result.data) : result.data;
            if (event) this.eventHandler?.(event as PiAgentEvent);
        } catch {
            logger.debug(this.ompFrames
                ? '[pi] Skipping malformed Oh My Pi frame'
                : `[pi] Skipping malformed JSON: ${line.slice(0, 100)}`);
        }
    }
}
