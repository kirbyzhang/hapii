import { EventEmitter } from 'node:events'
import { describe, expect, it, vi } from 'vitest'
import { PI_EXTENSION_SOURCE } from './hapiExtension'

function setup() {
    const process = Object.assign(new EventEmitter(), {
        env: { HAPI_OMP_MODEL_REFRESH: '1', HAPI_DISABLE_PEER_TOOLS: '1' },
        connected: true,
        send: vi.fn(),
    })
    const callbacks = new Map<string, (...args: unknown[]) => unknown>()
    const pi = { on: (name: string, handler: (...args: unknown[]) => unknown) => callbacks.set(name, handler), registerTool: vi.fn() }
    const source = PI_EXTENSION_SOURCE.replace("import { Type } from '@sinclair/typebox';", '').replace('export default ', '')
    const Type = new Proxy({}, { get: () => (value: unknown) => value })
    const extension = new Function('Type', 'process', source + '\nreturn hapiPiExtension;')(Type, process)
    extension(pi)
    const refresh = vi.fn().mockResolvedValue(undefined)
    const getDiscoveryFailures = vi.fn().mockReturnValue([])
    const registry = { refresh, getDiscoveryFailures }
    callbacks.get('session_start')!({}, { modelRegistry: registry })
    return { process, refresh, getDiscoveryFailures, registry }
}

describe('OMP model refresh extension', () => {
    it('refreshes only the registry through the private control channel', async () => {
        const { process, refresh } = setup()
        expect(process.send).toHaveBeenCalledWith({ type: 'hapi:omp:model-refresh-ready' }, expect.any(Function))
        process.emit('message', { type: 'hapi:omp:refresh-models', id: 'refresh-1' })
        await vi.waitFor(() => expect(process.send).toHaveBeenCalledWith({ type: 'hapi:omp:model-refresh-result', id: 'refresh-1', success: true }, expect.any(Function)))
        expect(refresh).toHaveBeenCalledWith('online', { keepSuppressedSelectors: true })
    })

    it('ignores malformed/unrelated messages and reports failures for retry', async () => {
        const { process, refresh } = setup()
        process.emit('message', { type: 'prompt', id: 'p' })
        process.emit('message', { type: 'hapi:omp:refresh-models', id: 1 })
        expect(refresh).not.toHaveBeenCalled()
        refresh.mockRejectedValueOnce(new Error('Catalog offline'))
        process.emit('message', { type: 'hapi:omp:refresh-models', id: 'refresh-1' })
        await vi.waitFor(() => expect(process.send).toHaveBeenCalledWith(expect.objectContaining({ id: 'refresh-1', success: false, error: 'Catalog offline' }), expect.any(Function)))
        process.emit('message', { type: 'hapi:omp:refresh-models', id: 'refresh-2' })
        await vi.waitFor(() => expect(process.send).toHaveBeenCalledWith(expect.objectContaining({ id: 'refresh-2', success: true }), expect.any(Function)))
    })

    it('explains when the native version is missing refresh diagnostics', async () => {
        const { process, registry } = setup()
        Object.assign(registry, { getDiscoveryFailures: undefined })
        process.emit('message', { type: 'hapi:omp:refresh-models', id: 'one' })
        await vi.waitFor(() => expect(process.send).toHaveBeenCalledWith(expect.objectContaining({ id: 'one', success: false, error: expect.stringContaining('Update Oh My Pi') }), expect.any(Function)))
    })

    it('reports cached provider fallback as a failed refresh, omitting provider details', async () => {
        const { process, getDiscoveryFailures } = setup()
        getDiscoveryFailures.mockReturnValue([{ provider: 'private-provider', status: 'cached', optional: false, error: 'private details' }])
        process.emit('message', { type: 'hapi:omp:refresh-models', id: 'one' })
        await vi.waitFor(() => expect(process.send).toHaveBeenCalledWith(expect.objectContaining({ id: 'one', success: false, error: expect.stringContaining('previous model list') }), expect.any(Function)))
        expect(JSON.stringify(process.send.mock.calls)).not.toContain('private details')
    })

    it('allows optional discovery failures and rejects overlapping operations', async () => {
        const { process, refresh, getDiscoveryFailures } = setup()
        getDiscoveryFailures.mockReturnValue([{ provider: 'local', optional: true }])
        let finish!: () => void
        refresh.mockImplementationOnce(() => new Promise<void>(resolve => { finish = resolve }))
        process.emit('message', { type: 'hapi:omp:refresh-models', id: 'one' })
        process.emit('message', { type: 'hapi:omp:refresh-models', id: 'two' })
        expect(refresh).toHaveBeenCalledTimes(1)
        expect(process.send).toHaveBeenCalledWith(expect.objectContaining({ id: 'two', success: false }), expect.any(Function))
        finish()
        await vi.waitFor(() => expect(process.send).toHaveBeenCalledWith(expect.objectContaining({ id: 'one', success: true }), expect.any(Function)))
    })
})
