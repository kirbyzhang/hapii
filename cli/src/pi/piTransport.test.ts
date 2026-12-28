import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import { EventEmitter } from 'node:events';

const mockSpawn = vi.fn();
vi.mock('node:child_process', () => ({
    get spawn() { return mockSpawn; }
}));

vi.mock('@/ui/logger', () => ({
    logger: {
        debug: vi.fn(),
        warn: vi.fn(),
        info: vi.fn()
    }
}));

function createMockProcess(): ChildProcessWithoutNullStreams & EventEmitter {
    const emitter = new EventEmitter() as ChildProcessWithoutNullStreams & EventEmitter;
    const stdin = new EventEmitter() as any;
    stdin.write = vi.fn().mockReturnValue(true);
    stdin.end = vi.fn();
    const stdout = new EventEmitter() as any;
    stdout.setEncoding = vi.fn();
    const stderr = new EventEmitter() as any;
    stderr.setEncoding = vi.fn();

    emitter.stdin = stdin;
    emitter.stdout = stdout;
    emitter.stderr = stderr;
    emitter.kill = vi.fn().mockReturnValue(true);
    Object.defineProperty(emitter, 'connected', { configurable: true, value: true });
    emitter.send = vi.fn().mockReturnValue(true);
    // pid is read-only in ChildProcess, use type assertion for mock
    (emitter as any).pid = 12345;

    return emitter;
}

const { PiTransport } = await import('./piTransport');

describe('PiTransport', () => {
    let mockProcess: ReturnType<typeof createMockProcess>;

    beforeEach(() => {
        vi.clearAllMocks();
        mockProcess = createMockProcess();
        mockSpawn.mockReturnValue(mockProcess);
    });

    describe('start()', () => {
        it('should spawn pi with correct args', () => {
            const transport = new PiTransport({ command: 'pi', args: ['--mode', 'rpc'], cwd: '/work' });
            transport.start();

            expect(mockSpawn).toHaveBeenCalledWith('pi', ['--mode', 'rpc'], expect.objectContaining({
                cwd: '/work',
                stdio: ['pipe', 'pipe', 'pipe']
            }));
        });

        it('should emit error event on ENOENT', () => {
            const transport = new PiTransport({ command: 'pi', args: ['--mode', 'rpc'], cwd: '/work' });
            transport.start();

            const errorSpy = vi.fn();
            transport.onError(errorSpy);

            const spawnError = new Error('spawn pi ENOENT') as NodeJS.ErrnoException;
            spawnError.code = 'ENOENT';
            mockProcess.emit('error', spawnError);

            expect(errorSpy).toHaveBeenCalledWith(expect.any(Error));
            expect(errorSpy.mock.calls[0][0].message).toContain('not found');
        });

        it('should ignore double-start call', () => {
            const transport = new PiTransport({ command: 'pi', args: ['--mode', 'rpc'], cwd: '/work' });
            transport.start();
            expect(mockSpawn).toHaveBeenCalledTimes(1);

            transport.start();
            expect(mockSpawn).toHaveBeenCalledTimes(1);
        });
    });

    describe('OMP model refresh control channel', () => {
        function readyTransport() {
            const transport = new PiTransport({ command: 'omp', args: ['--mode', 'rpc'], cwd: '/work', dialect: 'omp' });
            transport.start();
            mockProcess.emit('message', { type: 'hapi:omp:model-refresh-ready' });
            return transport;
        }

        it('shares one private request and accepts only its matching completion', async () => {
            const transport = readyTransport();
            const initialWrites = vi.mocked(mockProcess.stdin.write).mock.calls.length;
            const first = transport.refreshOmpModels();
            expect(transport.refreshOmpModels()).toBe(first);
            expect(mockProcess.send).toHaveBeenCalledTimes(1);
            const frame = vi.mocked(mockProcess.send).mock.calls[0][0] as unknown as { id: string; type: string };
            expect(frame.type).toBe('hapi:omp:refresh-models');
            mockProcess.emit('message', { type: 'hapi:omp:model-refresh-result', id: 'wrong', success: true });
            mockProcess.emit('message', { type: 'hapi:omp:model-refresh-result', id: frame.id, success: true });
            await first;
            expect(vi.mocked(mockProcess.stdin.write).mock.calls.length).toBe(initialWrites);
        });

        it('rejects unsupported extensions without sending a chat prompt', async () => {
            const transport = new PiTransport({ command: 'omp', args: [], cwd: '/work', dialect: 'omp' });
            transport.start();
            await expect(transport.refreshOmpModels()).rejects.toThrow('Reopen this session');
            expect(mockProcess.send).not.toHaveBeenCalled();
            expect(mockProcess.stdin.write).toHaveBeenCalledTimes(1); // protocol negotiation only
        });

        it('retains the running process after timeout and allows another refresh', async () => {
            vi.useFakeTimers();
            try {
                const transport = readyTransport();
                const pending = expect(transport.refreshOmpModels()).rejects.toThrow('timed out');
                await vi.advanceTimersByTimeAsync(18_000);
                await pending;
                expect(mockProcess.kill).not.toHaveBeenCalled();
                const retry = transport.refreshOmpModels();
                const frame = vi.mocked(mockProcess.send).mock.calls[1][0] as unknown as { id: string };
                mockProcess.emit('message', { type: 'hapi:omp:model-refresh-result', id: frame.id, success: true });
                await retry;
            } finally { vi.useRealTimers(); }
        });

        it('rejects pending refresh when the process disconnects', async () => {
            const transport = readyTransport();
            const pending = expect(transport.refreshOmpModels()).rejects.toThrow('disconnected');
            mockProcess.emit('disconnect');
            await pending;
            expect(mockProcess.kill).not.toHaveBeenCalled();
        });
    });

    describe('send()', () => {
        it('should write JSON to stdin', () => {
            const transport = new PiTransport({ command: 'pi', args: ['--mode', 'rpc'], cwd: '/work' });
            transport.start();

            transport.send({ type: 'prompt', message: 'hello' });
            expect(mockProcess.stdin.write).toHaveBeenCalledWith(
                JSON.stringify({ type: 'prompt', message: 'hello' }) + '\n'
            );
        });

        it('should handle EPIPE gracefully without throwing', () => {
            const transport = new PiTransport({ command: 'pi', args: ['--mode', 'rpc'], cwd: '/work' });
            transport.start();

            mockProcess.stdin.write = vi.fn().mockImplementation(() => {
                const err = new Error('write EPIPE') as NodeJS.ErrnoException;
                err.code = 'EPIPE';
                throw err;
            });

            expect(() => transport.send({ type: 'prompt', message: 'test' })).not.toThrow();
        });
    });

    describe('onEvent()', () => {
        it('should parse valid JSONL from stdout and call handler', () => {
            const transport = new PiTransport({ command: 'pi', args: ['--mode', 'rpc'], cwd: '/work' });
            transport.start();

            const handler = vi.fn();
            transport.onEvent(handler);

            const event = { type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: 'hello' } };
            mockProcess.stdout.emit('data', JSON.stringify(event) + '\n');

            expect(handler).toHaveBeenCalledWith(event);
        });

        it('should skip malformed JSON and not crash', () => {
            const transport = new PiTransport({ command: 'pi', args: ['--mode', 'rpc'], cwd: '/work' });
            transport.start();

            const handler = vi.fn();
            transport.onEvent(handler);

            mockProcess.stdout.emit('data', 'not-json\n');
            expect(handler).not.toHaveBeenCalled();
        });

        it('should handle multiple JSONL lines in one chunk', () => {
            const transport = new PiTransport({ command: 'pi', args: ['--mode', 'rpc'], cwd: '/work' });
            transport.start();

            const handler = vi.fn();
            transport.onEvent(handler);

            const event1 = { type: 'turn_start' };
            const event2 = { type: 'turn_end', message: {} };
            mockProcess.stdout.emit('data', JSON.stringify(event1) + '\n' + JSON.stringify(event2) + '\n');

            expect(handler).toHaveBeenCalledTimes(2);
            expect(handler).toHaveBeenCalledWith(event1);
            expect(handler).toHaveBeenCalledWith(event2);
        });

        it('should buffer and reassemble split JSONL across chunks', () => {
            const transport = new PiTransport({ command: 'pi', args: ['--mode', 'rpc'], cwd: '/work' });
            transport.start();

            const handler = vi.fn();
            transport.onEvent(handler);

            const event = { type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: 'hello' } };
            const fullLine = JSON.stringify(event) + '\n';

            // Split the line into two chunks — no newline in first chunk
            mockProcess.stdout.emit('data', fullLine.slice(0, 20));
            expect(handler).not.toHaveBeenCalled();

            // Send the rest with newline
            mockProcess.stdout.emit('data', fullLine.slice(20));
            expect(handler).toHaveBeenCalledTimes(1);
            expect(handler).toHaveBeenCalledWith(event);
        });
    });

    describe('Oh My Pi dialect', () => {
        function startOmp() {
            const transport = new PiTransport({ command: 'omp', args: ['--mode', 'rpc'], cwd: '/work', dialect: 'omp' });
            const handler = vi.fn();
            transport.onEvent(handler);
            transport.start();
            const emit = (...frames: unknown[]) => mockProcess.stdout.emit('data', frames.map(frame => JSON.stringify(frame) + '\n').join(''));
            const negotiation = JSON.parse(String(vi.mocked(mockProcess.stdin.write).mock.calls[0]?.[0]));
            const acceptV2 = () => emit({
                type: 'response', command: 'negotiate_protocol', id: negotiation.id,
                success: true, data: { protocolVersion: 2 },
            });
            return { transport, handler, negotiation, emit, acceptV2 };
        }

        it('negotiates on stdin before the first request and delivers a multimegabyte history response in order', () => {
            const { transport, handler, negotiation, emit, acceptV2 } = startOmp();
            transport.send({ type: 'get_entries', id: 'history' });
            expect(negotiation).toMatchObject({ type: 'negotiate_protocol', protocolVersion: 2 });
            expect(mockProcess.stdin.write).toHaveBeenNthCalledWith(2, '{"type":"get_entries","id":"history"}\n');
            acceptV2();
            expect(handler).not.toHaveBeenCalled();

            const body = '字'.repeat(1_300_000);
            const response = { type: 'response', command: 'get_entries', id: 'history', success: true, data: { entries: [body] } };
            const bytes = Buffer.from(JSON.stringify(response), 'utf8');
            const chunkBytes = 256 * 1024;
            const count = Math.ceil(bytes.length / chunkBytes);
            for (let index = 0; index < count; index++) {
                emit({
                    type: 'rpc_chunk', chunkId: 'native-sequence', index, count, byteLength: bytes.length,
                    data: bytes.subarray(index * chunkBytes, (index + 1) * chunkBytes).toString('base64'),
                });
                if (index < count - 1) expect(handler).not.toHaveBeenCalled();
            }
            const subsequent = { type: 'response', command: 'get_state', id: 'state', success: true };
            emit(subsequent);
            expect(handler).toHaveBeenCalledTimes(2);
            expect(handler.mock.calls[0]?.[0]).toMatchObject({ command: 'get_entries', id: 'history', success: true });
            expect(handler.mock.calls[0]?.[0].data.entries[0] === body).toBe(true);
            expect(handler.mock.calls[1]).toEqual([subsequent]);
        });

        it.each([true, false])('keeps processing ordinary frames after negotiation is rejected (echoes id: %s)', (echoesId) => {
            const { handler, negotiation, emit } = startOmp();
            const state = { type: 'response', command: 'get_state', success: true, id: 'initial-state' };
            emit(
                { type: 'response', command: 'negotiate_protocol', id: echoesId ? negotiation.id : undefined,
                    success: false, error: 'Unknown command' },
                state,
            );
            expect(handler.mock.calls).toEqual([[state]]);
        });

        it.each([
            ['an oversized declaration', { byteLength: 64 * 1024 * 1024 + 1 }],
            ['an out-of-order start', { index: 1 }],
            ['noncanonical base64', { data: 'not-base64' }],
        ])('rejects %s without forwarding frames from the failed transport', (_label, patch) => {
            const { transport, handler, emit, acceptV2 } = startOmp();
            const fail = vi.fn();
            transport.onError(fail);
            acceptV2();
            emit(
                { type: 'rpc_chunk', chunkId: 'native', index: 0, count: 5, byteLength: 1024 * 1024, data: 'YQ==', ...patch },
                { type: 'turn_start' },
            );
            expect(fail).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ message: expect.stringContaining('RPC') }));
            expect(handler).not.toHaveBeenCalled();
        });

        it('rejects a sequence interrupted by an ordinary frame', () => {
            const { transport, handler, emit, acceptV2 } = startOmp();
            const fail = vi.fn();
            transport.onError(fail);
            acceptV2();
            emit(
                { type: 'rpc_chunk', chunkId: 'native', index: 0, count: 5, byteLength: 1024 * 1024, data: 'YQ==' },
                { type: 'turn_start' },
            );
            expect(fail).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ message: expect.stringContaining('interrupted') }));
            expect(handler).not.toHaveBeenCalled();
        });

        it('maps the command catalog both ways without classifying OMP builtins as skills', () => {
            const { transport, handler, emit } = startOmp();
            const request = { type: 'get_commands' as const, id: '5' };
            transport.send(request);
            expect(mockProcess.stdin.write).toHaveBeenCalledWith('{"type":"get_available_commands","id":"5"}\n');

            const supported = [
                { name: 'review', source: 'extension' },
                { name: 'skill:review', source: 'skill' },
            ];
            const prompts = [
                { name: 'plan-template', source: 'custom' },
                { name: 'review-template', source: 'file' },
                { name: 'mcp-template', source: 'mcp_prompt' },
            ];
            const commands = [{ name: 'help', source: 'builtin' }, { name: 'fast', source: 'builtin' }, ...supported, ...prompts];
            emit({ type: 'response', command: 'get_available_commands', id: '5', success: true, data: { commands } },
                { type: 'available_commands_update', commands },
                { type: 'response', command: 'get_available_commands', id: '6', success: false, error: 'Unavailable' });
            const response = { type: 'response', command: 'get_commands', success: true, data: {
                commands: [{ name: 'fast', source: 'extension' }, ...supported, ...prompts.map(prompt => ({ ...prompt, source: 'prompt' }))],
            } };
            expect(handler.mock.calls).toEqual([
                [{ ...response, id: '5' }],
                [response],
                [{ type: 'response', command: 'get_commands', id: '6', success: false, error: 'Unavailable' }],
            ]);
        });

        it('waits for session settlement after both a yield and terminal agent_end and translates the title', () => {
            const { handler, emit } = startOmp();
            const yielded = { type: 'agent_end', messages: [], isTerminal: false, yielded: true };
            const terminal = { type: 'agent_end', messages: [], isTerminal: true, yielded: true };
            emit(yielded, terminal, { type: 'session_settled' }, { type: 'session_info_update', title: 'New title' });
            expect(handler.mock.calls).toEqual([
                [{ ...yielded, willRetry: true }],
                [{ ...terminal, willRetry: true }],
                [{ type: 'agent_settled' }],
                [{ type: 'session_info_changed', name: 'New title' }],
            ]);
        });

        it('cancels unsupported and secret dialogs without forwarding their contents or changing confirmation', () => {
            const { handler, emit } = startOmp();
            const confirm = { type: 'extension_ui_request', id: '4', method: 'confirm', title: 'Allow?', message: 'A normal confirmation' };
            emit(
                { type: 'extension_ui_request', id: '2', method: 'input', secret: true, title: 'Password' },
                { type: 'extension_ui_request', id: '3', method: 'select', selectionMarker: 'checkbox', options: ['Read', 'Write'] },
                confirm,
                { type: 'extension_ui_request', id: '5', method: 'ask', questions: [] },
            );
            expect(handler.mock.calls).toEqual([[confirm]]);
            expect(vi.mocked(mockProcess.stdin.write).mock.calls.slice(1).map(([line]) => JSON.parse(String(line)))).toEqual(
                ['2', '3', '5'].map(id => ({ type: 'extension_ui_response', id, cancelled: true }))
            );
        });

        it('passes Oh My Pi forms to the form handler and suppresses raw ask tool frames', () => {
            const { handler, emit } = startOmp();
            const form = { type: 'extension_ui_request', id: '1', method: 'form', html: '<form><input name="answer"></form>' };
            const otherTool = { type: 'tool_execution_start', toolName: 'read', toolCallId: '2', args: {} };
            emit(
                { type: 'tool_execution_start', toolName: 'ask', toolCallId: '1', args: { html: form.html } },
                form,
                { type: 'tool_execution_update', toolName: 'ask', toolCallId: '1' },
                { type: 'tool_execution_end', toolName: 'ask', toolCallId: '1', result: { private: 'hidden' } },
                otherTool,
            );
            expect(handler.mock.calls).toEqual([[form], [otherTool]]);
            expect(mockProcess.stdin.write).toHaveBeenCalledTimes(1);
        });

        it('keeps Pi commands and lifecycle frames unchanged when no dialect is set', () => {
            const transport = new PiTransport({ command: 'pi', args: ['--mode', 'rpc'], cwd: '/work' });
            const handler = vi.fn();
            transport.onEvent(handler);
            transport.start();
            transport.send({ type: 'get_commands' });
            expect(mockProcess.stdin.write).toHaveBeenCalledWith('{"type":"get_commands"}\n');
            const event = { type: 'agent_end', messages: [] };
            mockProcess.stdout.emit('data', JSON.stringify(event) + '\n');
            expect(handler.mock.calls).toEqual([[event]]);
        });
    });

    describe('kill()', () => {
        it('should send SIGTERM to the process', () => {
            const transport = new PiTransport({ command: 'pi', args: ['--mode', 'rpc'], cwd: '/work' });
            transport.start();

            transport.kill();
            expect(mockProcess.kill).toHaveBeenCalledWith('SIGTERM');
        });

        it('should be a no-op when process is not running', () => {
            const transport = new PiTransport({ command: 'pi', args: ['--mode', 'rpc'], cwd: '/work' });
            expect(() => transport.kill()).not.toThrow();
        });
    });

    describe('onClose()', () => {
        it('does not report stdout end as a synthetic close before the real exit code', () => {
            const transport = new PiTransport({ command: 'pi', args: ['--mode', 'rpc'], cwd: '/work' });
            transport.start();
            const closeHandler = vi.fn();
            transport.onClose(closeHandler);

            mockProcess.stdout.emit('end');
            expect(closeHandler).not.toHaveBeenCalled();
            mockProcess.emit('close', 7, null);
            mockProcess.emit('close', 7, null);
            expect(closeHandler).toHaveBeenCalledTimes(1);
            expect(closeHandler).toHaveBeenCalledWith(7, null);
        });

        it('should call handler when subprocess exits', () => {
            const transport = new PiTransport({ command: 'pi', args: ['--mode', 'rpc'], cwd: '/work' });
            transport.start();

            const closeHandler = vi.fn();
            transport.onClose(closeHandler);

            mockProcess.emit('close', 1, null);
            expect(closeHandler).toHaveBeenCalledWith(1, null);
        });

        it('should call handler with signal when killed by signal', () => {
            const transport = new PiTransport({ command: 'pi', args: ['--mode', 'rpc'], cwd: '/work' });
            transport.start();

            const closeHandler = vi.fn();
            transport.onClose(closeHandler);

            mockProcess.emit('close', null, 'SIGTERM');
            expect(closeHandler).toHaveBeenCalledWith(null, 'SIGTERM');
        });
    });
});
