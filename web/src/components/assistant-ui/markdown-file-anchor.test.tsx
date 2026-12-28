import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import React from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { defaultComponents, MarkdownFileBaseContext, UriConfirmProvider } from '@/components/assistant-ui/markdown-text'
import { MarkdownRenderer } from '@/components/MarkdownRenderer'
import { I18nProvider } from '@/lib/i18n-context'
import { encodeBase64 } from '@/lib/utils'
import { AppContextProvider } from '@/lib/app-context'
import { ApiClient } from '@/api/client'

const mocks = vi.hoisted(() => ({
    navigate: vi.fn(),
    chat: { sessionId: 'session-1', metadata: { path: '/workspace/project' } } as {
        sessionId: string; metadata: { path: string }
    } | null,
}))

vi.mock('@tanstack/react-router', () => ({
    useNavigate: () => mocks.navigate,
}))

vi.mock('@/components/AssistantChat/context', () => ({
    useOptionalHappyChatContext: () => mocks.chat,
}))

const AnchorComponent = (defaultComponents as Record<string, unknown>).a as React.ComponentType<
    React.ComponentPropsWithoutRef<'a'>
>

function renderFileAnchor(filePath: string) {
    return render(
        <I18nProvider>
            <UriConfirmProvider>
                <AnchorComponent href={`hapi-file:${encodeURIComponent(filePath)}`}>
                    {filePath}
                </AnchorComponent>
            </UriConfirmProvider>
        </I18nProvider>
    )
}

beforeEach(() => {
    cleanup()
    mocks.navigate.mockReset()
    mocks.chat = { sessionId: 'session-1', metadata: { path: '/workspace/project' } }
})

describe('sandbox artifact links', () => {
    it.each([
        ['/mnt/data/Collect-SMB-Performance.ps1', '/mnt/data/Collect-SMB-Performance.ps1'],
        ['/mnt/data/%E6%8E%A1%E6%A8%A3%20v1.ps1', '/mnt/data/採樣 v1.ps1'],
        ['/mnt/data/report.pdf%3A12', '/mnt/data/report.pdf:12'],
        ['/mnt/data/report.pdf:12:3', '/mnt/data/report.pdf'],
    ])('confirms an ordinary absolute artifact link without a sandbox prefix: %s', async (href, path) => {
        const api = new ApiClient('test')
        const prepare = vi.spyOn(api, 'prepareExternalFile').mockResolvedValue({ success: false, error: 'Machine offline' })
        const decide = vi.spyOn(api, 'decideExternalFile')
        render(
            <I18nProvider>
                <AppContextProvider value={{ api, token: 'test', baseUrl: 'https://hapi.example' }}>
                    <MarkdownRenderer content={`[下載腳本](${href})`} />
                </AppContextProvider>
            </I18nProvider>,
        )
        const button = screen.getByRole('button', { name: '下載腳本' })
        expect(prepare).not.toHaveBeenCalled()
        expect(screen.queryByRole('link', { name: '下載腳本' })).toBeNull()
        fireEvent.click(button)
        expect(prepare).toHaveBeenCalledWith('session-1', path)
        expect(await screen.findByRole('alert')).toHaveTextContent('Machine offline')
        expect(decide).not.toHaveBeenCalled()
        expect(mocks.navigate).not.toHaveBeenCalled()
    })

    it('routes a Markdown PDF link to the original workspace file and download page', () => {
        render(<I18nProvider><MarkdownRenderer content="[下載 PDF](sandbox:/workspace/project/報告%20v1.pdf)" /></I18nProvider>)
        const link = screen.getByRole('link', { name: '下載 PDF' })
        const href = new URL(link.getAttribute('href')!, 'https://hapi.example')
        expect(href.pathname).toBe('/sessions/session-1/file')
        expect(href.searchParams.get('path')).toBe(encodeBase64('/workspace/project/報告 v1.pdf'))
        expect(href.searchParams.get('origin')).toBe('chat')
        fireEvent.click(link)
        expect(mocks.navigate).toHaveBeenCalledWith({
            to: '/sessions/$sessionId/file', params: { sessionId: 'session-1' },
            search: { path: encodeBase64('/workspace/project/報告 v1.pdf'), origin: 'chat' },
            resetScroll: false,
        })
        expect(screen.queryByRole('dialog')).toBeNull()
    })

    it.each([
        '/mnt/data/report.pdf',
        '/workspace/project-sibling/report.pdf',
    ])('requests confirmation for an external file at its original path: %s', async path => {
        const api = new ApiClient('test')
        const prepare = vi.spyOn(api, 'prepareExternalFile').mockResolvedValue({ success: false, error: 'Machine offline' })
        const decide = vi.spyOn(api, 'decideExternalFile')
        render(
            <I18nProvider>
                <AppContextProvider value={{ api, token: 'test', baseUrl: 'https://hapi.example' }}>
                    <MarkdownRenderer content={`[下載 PDF](sandbox:${path})`} />
                </AppContextProvider>
            </I18nProvider>,
        )
        const linkButton = screen.getByRole('button', { name: '下載 PDF' })
        expect(linkButton).toHaveAttribute('aria-haspopup', 'dialog')
        expect(prepare).not.toHaveBeenCalled()
        fireEvent.click(linkButton)
        expect(prepare).toHaveBeenCalledWith('session-1', path)
        expect(await screen.findByRole('alert')).toHaveTextContent('Machine offline')
        expect(decide).not.toHaveBeenCalled()
        expect(mocks.navigate).not.toHaveBeenCalled()
    })

    it.each([
        'sandbox:/workspace/project/../secret.pdf',
        'sandbox:/workspace/project/%2e%2e/secret.pdf',
        'sandbox://host/workspace/project/report.pdf',
        'sandbox:/workspace/project/report.pdf?download=1',
        's%61ndbox:/workspace/project/report.pdf',
        's%61ndbox:/workspace/project/report%ZZ.pdf',
        's%61ndbox:report%ZZ.pdf',
        's%61ndbox%3Areport%ZZ.pdf:tail',
        's%2561ndbox:/workspace/project/report.pdf',
        ' sandbox:/workspace/project/report.pdf',
        'san\t db ox:/workspace/project/report.pdf',
        '%C2%A0sandbox:report%ZZ.pdf',
        's%61ndbox%3A%C3%28notes.pdf:tail',
    ])('keeps forbidden links inert without falling back to custom URI confirmation: %s', href => {
        render(<I18nProvider><UriConfirmProvider><AnchorComponent href={href}>下載</AnchorComponent></UriConfirmProvider></I18nProvider>)
        expect(screen.queryByRole('link')).toBeNull()
        expect(screen.queryByRole('button', { name: '下載' })).toBeNull()
        fireEvent.click(screen.getByText('下載'))
        expect(mocks.navigate).not.toHaveBeenCalled()
        expect(screen.queryByRole('dialog')).toBeNull()
    })

    it('does not make sandbox links navigable without session context', () => {
        mocks.chat = null
        render(<I18nProvider><MarkdownRenderer content="[下載](sandbox:/workspace/project/report.pdf)" /></I18nProvider>)
        expect(screen.queryByRole('link')).toBeNull()
        expect(screen.queryByRole('button', { name: '下載' })).toBeNull()
    })

    it('uses the file preview session and preserves its browsing context', () => {
        render(
            <I18nProvider>
                <MarkdownFileBaseContext.Provider value={{
                    sessionId: 'preview-session', filePath: '/workspace/project/README.md',
                    workspacePath: '/workspace/project', fileSearch: { tab: 'directories', query: 'pdf' },
                }}>
                    <MarkdownRenderer content="[下載](sandbox:/workspace/project/reports/result.pdf)" />
                </MarkdownFileBaseContext.Provider>
            </I18nProvider>,
        )
        const href = new URL(screen.getByRole('link', { name: '下載' }).getAttribute('href')!, 'https://hapi.example')
        expect(href.pathname).toBe('/sessions/preview-session/file')
        expect(href.searchParams.get('path')).toBe(encodeBase64('/workspace/project/reports/result.pdf'))
        expect(href.searchParams.get('tab')).toBe('directories')
        expect(href.searchParams.get('query')).toBe('pdf')
    })

    it('uses the file preview session for an external confirmation', async () => {
        const api = new ApiClient('test')
        const prepare = vi.spyOn(api, 'prepareExternalFile').mockResolvedValue({ success: false, error: 'Machine offline' })
        render(
            <I18nProvider>
                <AppContextProvider value={{ api, token: 'test', baseUrl: 'https://hapi.example' }}>
                    <MarkdownRenderer
                        standalone
                        sessionId="preview-session"
                        filePath="/other-workspace/README.md"
                        workspacePath="/other-workspace"
                        content="[下載](sandbox:/workspace/project/report.pdf)"
                    />
                </AppContextProvider>
            </I18nProvider>,
        )
        fireEvent.click(screen.getByRole('button', { name: '下載' }))
        expect(prepare).toHaveBeenCalledExactlyOnceWith('preview-session', '/workspace/project/report.pdf')
        expect(await screen.findByRole('alert')).toHaveTextContent('Machine offline')
    })

    it('keeps an interactive image separate from the external download button', () => {
        const PreviewImage = ({ src }: { src: string }) => (
            <button type="button" aria-label="Preview image"><img src={src} alt="" /></button>
        )
        render(
            <I18nProvider>
                <AppContextProvider value={{ api: new ApiClient('test'), token: 'test', baseUrl: 'https://hapi.example' }}>
                    <UriConfirmProvider>
                        <AnchorComponent href="sandbox:/mnt/data/report.pdf">
                            <PreviewImage src="/figure.png" />
                            下載
                        </AnchorComponent>
                    </UriConfirmProvider>
                </AppContextProvider>
            </I18nProvider>,
        )
        expect(screen.getByRole('button', { name: '下載' })).not.toContainElement(screen.getByRole('button', { name: 'Preview image' }))
    })

    it('does not borrow a surrounding chat workspace when the file preview has none', () => {
        render(
            <I18nProvider>
                <MarkdownFileBaseContext.Provider value={{
                    sessionId: 'preview-session', filePath: '/workspace/project/README.md',
                    workspacePath: null, fileSearch: {},
                }}>
                    <MarkdownRenderer content="[下載](sandbox:/workspace/project/result.pdf)" />
                </MarkdownFileBaseContext.Provider>
            </I18nProvider>,
        )
        expect(screen.queryByRole('link')).toBeNull()
        expect(screen.queryByRole('button', { name: '下載' })).toBeNull()
    })
})

describe('chat file anchors', () => {
    it('marks file previews as originating from chat for deterministic back navigation', () => {
        const filePath = 'docs/guide.md'
        renderFileAnchor(filePath)
        const link = screen.getByRole('link', { name: filePath })
        const href = new URL(link.getAttribute('href')!, 'https://hapi.example')

        expect(href.pathname).toBe('/sessions/session-1/file')
        expect(href.searchParams.get('path')).toBe(encodeBase64(filePath))
        expect(href.searchParams.get('origin')).toBe('chat')

        fireEvent.click(link)

        expect(mocks.navigate).toHaveBeenCalledWith({
            to: '/sessions/$sessionId/file',
            params: { sessionId: 'session-1' },
            search: {
                path: encodeBase64(filePath),
                origin: 'chat',
            },
            resetScroll: false,
        })
    })
})
