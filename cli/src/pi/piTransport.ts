import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { logger } from '@/ui/logger';
import { JsonLineParser } from '@/utils/jsonLineParser';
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

    constructor(options: PiTransportOptions) {
        super();
        this.options = options;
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
            stdio: ['pipe', 'pipe', 'pipe'],
            env: this.options.env
        }) as ChildProcessWithoutNullStreams;

        this.process.stdout.setEncoding('utf8');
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
            if (this.closeReported) return;
            this.closeReported = true;
            this.closeHandler?.(code, signal);
        });

        this.process.on('error', (err) => {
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
    }

    send(message: PiRpcCommand): void {
        if (!this.process || this.killed || this.exited || this.process.stdin.destroyed || this.process.stdin.writableEnded) {
            logger.debug('[pi] Dropping message: transport not running');
            return;
        }
        try {
            const command = this.options.dialect === 'omp' && message.type === 'get_commands'
                ? { ...message, type: 'get_available_commands' }
                : message;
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
                if (event.method === 'form' || event.method === 'ask'
                    || (event.method === 'input' && event.secret === true)
                    || (event.method === 'select' && event.selectionMarker === 'checkbox')) {
                    // HAPI cannot render the form, mask answers, or represent
                    // checkbox selections. A cancellation unblocks OMP without
                    // copying these payloads into the session transcript.
                    if (typeof event.id === 'string' && event.id.length > 0) {
                        this.send({ type: 'extension_ui_response', id: event.id, cancelled: true });
                    }
                    return null;
                }
                if (event.method === 'open_url') return null;
                return event;
            default:
                return event;
        }
    }

    protected handleLine(line: string): void {
        try {
            const parsed = JSON.parse(line);
            const result = PiAgentEventSchema.safeParse(parsed);
            if (result.success) {
                const event = this.options.dialect === 'omp' ? this.normalizeOmpEvent(result.data) : result.data;
                if (event) this.eventHandler?.(event as PiAgentEvent);
            }
        } catch {
            logger.debug(this.options.dialect === 'omp'
                ? '[pi] Skipping malformed Oh My Pi frame'
                : `[pi] Skipping malformed JSON: ${line.slice(0, 100)}`);
        }
    }
}
