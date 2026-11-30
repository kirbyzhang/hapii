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
            return { transport, handler, emit };
        }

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
                { type: 'extension_ui_request', id: '1', method: 'form', html: '<form>private input</form>' },
                { type: 'extension_ui_request', id: '2', method: 'input', secret: true, title: 'Password' },
                { type: 'extension_ui_request', id: '3', method: 'select', selectionMarker: 'checkbox', options: ['Read', 'Write'] },
                confirm,
                { type: 'extension_ui_request', id: '5', method: 'ask', questions: [] },
            );
            expect(handler.mock.calls).toEqual([[confirm]]);
            expect(vi.mocked(mockProcess.stdin.write).mock.calls.map(([line]) => JSON.parse(String(line)))).toEqual(
                ['1', '2', '3', '5'].map(id => ({ type: 'extension_ui_response', id, cancelled: true }))
            );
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
