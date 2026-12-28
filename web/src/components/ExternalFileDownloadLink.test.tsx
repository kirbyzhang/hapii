import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { DecideExternalFileResponse, PrepareExternalFileResponse } from '@hapi/protocol'
import { ApiClient } from '@/api/client'
import { AppContextProvider } from '@/lib/app-context'
import { I18nProvider } from '@/lib/i18n-context'
import { ExternalFileDownloadLink } from './ExternalFileDownloadLink'

const submit = vi.fn<(form: HTMLFormElement) => void>()

const sessionId = 'session-1'
const path = '/mnt/data/report.pdf'
const token = '11111111-1111-4111-8111-111111111111'
const nextToken = '22222222-2222-4222-8222-222222222222'

function prepareResponse(grant = token): PrepareExternalFileResponse {
    return {
        success: true,
        machineId: 'runner-id',
        machineName: 'build-runner',
        file: {
            token: grant,
            requestedPath: path,
            path: '/exports/2026/report.pdf',
            fileName: 'report.pdf',
            size: 1536,
            modified: Date.now(),
            expiresAt: Date.now() + 120_000,
        },
    }
}

function deferred<T>() {
    let resolve!: (value: T) => void
    const promise = new Promise<T>(resolvePromise => { resolve = resolvePromise })
    return { promise, resolve }
}

function renderLink() {
    const api = new ApiClient('test', { baseUrl: 'https://hapi.example' })
    const prepare = vi.spyOn(api, 'prepareExternalFile').mockResolvedValue(prepareResponse())
    const decide = vi.spyOn(api, 'decideExternalFile').mockResolvedValue({ success: true, cancelled: true })
    const view = render(
        <I18nProvider>
            <AppContextProvider value={{ api, token: 'test', baseUrl: 'https://hapi.example' }}>
                <ExternalFileDownloadLink sessionId={sessionId} path={path}>Report PDF</ExternalFileDownloadLink>
            </AppContextProvider>
        </I18nProvider>,
    )
    return { ...view, prepare, decide }
}

function openDialog() {
    fireEvent.click(screen.getByRole('button', { name: 'Report PDF' }))
}

function confirmButton() {
    return screen.getByRole('button', { name: 'Confirm and download' })
}

beforeEach(() => {
    localStorage.setItem('hapi-lang', 'en')
    vi.clearAllMocks()
    vi.spyOn(HTMLFormElement.prototype, 'submit').mockImplementation(function (this: HTMLFormElement) {
        submit(this)
    })
})

afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
    document.querySelectorAll('iframe').forEach(frame => frame.remove())
    localStorage.removeItem('hapi-lang')
    vi.unstubAllGlobals()
})

describe('ExternalFileDownloadLink', () => {
    it('prepares on click, displays the actual file, and consumes each grant only once', async () => {
        const { prepare, decide } = renderLink()
        const pending = deferred<PrepareExternalFileResponse>()
        const approval = deferred<DecideExternalFileResponse>()
        prepare.mockReturnValueOnce(pending.promise).mockResolvedValueOnce(prepareResponse(nextToken))
        decide.mockReturnValueOnce(approval.promise)

        expect(prepare).not.toHaveBeenCalled()
        expect(decide).not.toHaveBeenCalled()
        openDialog()
        expect(prepare).toHaveBeenCalledExactlyOnceWith(sessionId, path)
        expect(confirmButton()).toBeDisabled()
        expect(screen.getByRole('status')).toHaveTextContent('Checking the file')
        expect(decide).not.toHaveBeenCalled()
        await act(async () => pending.resolve(prepareResponse()))
        expect(confirmButton()).toBeEnabled()
        expect(screen.getByRole('dialog')).toHaveTextContent('build-runner')
        expect(screen.getByText('/exports/2026/report.pdf')).toBeVisible()
        expect(screen.getByText(path)).toBeVisible()
        expect(screen.getByText('1.5 KB')).toBeVisible()

        const confirm = confirmButton()
        fireEvent.click(confirm)
        fireEvent.click(confirm)
        expect(decide).toHaveBeenCalledExactlyOnceWith(sessionId, token, true)
        expect(submit).not.toHaveBeenCalled()
        const ticket = 'one-time-ticket'
        await act(async () => approval.resolve({ success: true, fileName: 'report.pdf', size: 1536, ticket }))
        expect(submit).toHaveBeenCalledTimes(1)
        const form = submit.mock.calls[0][0]
        expect(form.method).toBe('post')
        expect(form.enctype).toBe('application/x-www-form-urlencoded')
        expect(form.action).toBe('https://hapi.example/api/external-file/download')
        expect(Array.from(new FormData(form).entries())).toEqual([['ticket', ticket]])
        expect(document.querySelector(`iframe[name="${form.target}"]`)).not.toBeNull()
        expect(form.isConnected).toBe(false)
        expect(screen.queryByRole('dialog')).toBeNull()

        openDialog()
        await waitFor(() => expect(confirmButton()).toBeEnabled())
        expect(prepare).toHaveBeenCalledTimes(2)
        expect(decide).toHaveBeenCalledTimes(1)
    })

    it.each(['Cancel', 'Escape', 'Outside click'] as const)('releases the grant on %s and sends no approval', async action => {
        const { decide } = renderLink()
        openDialog()
        await waitFor(() => expect(confirmButton()).toBeEnabled())
        if (action === 'Escape') fireEvent.keyDown(document, { key: 'Escape' })
        else if (action === 'Outside click') fireEvent.pointerDown(document.body)
        else fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
        expect(decide).toHaveBeenCalledExactlyOnceWith(sessionId, token, false)
        expect(submit).not.toHaveBeenCalled()
        expect(screen.queryByRole('dialog')).toBeNull()
    })

    it('releases an old preparation arriving after dismissal without affecting the next confirmation', async () => {
        const { prepare, decide } = renderLink()
        const pending = deferred<PrepareExternalFileResponse>()
        prepare.mockReturnValueOnce(pending.promise).mockResolvedValueOnce(prepareResponse(nextToken))
        openDialog()
        fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
        expect(decide).not.toHaveBeenCalled()
        openDialog()
        await waitFor(() => expect(confirmButton()).toBeEnabled())
        await act(async () => pending.resolve(prepareResponse()))
        expect(decide).toHaveBeenCalledExactlyOnceWith(sessionId, token, false)
        expect(confirmButton()).toBeEnabled()
        fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
        expect(decide).toHaveBeenNthCalledWith(2, sessionId, nextToken, false)
        expect(submit).not.toHaveBeenCalled()
    })

    it('releases a prepared grant after the link unmounts while waiting for the runner', async () => {
        const { prepare, decide, unmount } = renderLink()
        const pending = deferred<PrepareExternalFileResponse>()
        prepare.mockReturnValueOnce(pending.promise)
        openDialog()
        unmount()
        await act(async () => pending.resolve(prepareResponse()))
        expect(decide).toHaveBeenCalledExactlyOnceWith(sessionId, token, false)
        expect(submit).not.toHaveBeenCalled()
    })

    it('shows expiration and requires a new click and confirmation after failed approval', async () => {
        const { prepare, decide } = renderLink()
        prepare.mockResolvedValueOnce(prepareResponse()).mockResolvedValueOnce(prepareResponse(nextToken))
        decide.mockResolvedValueOnce({ success: false, error: 'Download approval expired' })
        openDialog()
        await waitFor(() => expect(confirmButton()).toBeEnabled())
        fireEvent.click(confirmButton())
        expect(await screen.findByRole('alert')).toHaveTextContent('Download approval expired')
        expect(confirmButton()).toBeDisabled()
        expect(decide).toHaveBeenCalledExactlyOnceWith(sessionId, token, true)
        expect(submit).not.toHaveBeenCalled()

        fireEvent.keyDown(document, { key: 'Escape' })
        openDialog()
        await waitFor(() => expect(confirmButton()).toBeEnabled())
        expect(prepare).toHaveBeenCalledTimes(2)
        expect(decide).toHaveBeenCalledTimes(1)
    })

    it.each([
        { fileName: 'other.pdf', size: 1536, ticket: 'ticket' },
        { fileName: 'report.pdf', size: 1537, ticket: 'ticket' },
        { fileName: 'report.pdf', size: 1536, ticket: '' },
    ])('does not submit an invalid approval: %o', async result => {
        const { decide } = renderLink()
        decide.mockResolvedValueOnce({ success: true, ...result })
        openDialog()
        await waitFor(() => expect(confirmButton()).toBeEnabled())
        fireEvent.click(confirmButton())
        expect(await screen.findByRole('alert')).toBeVisible()
        expect(submit).not.toHaveBeenCalled()
    })

    it('never retries a decision after an authorization response', async () => {
        const fetch = vi.fn().mockResolvedValue(new Response(null, { status: 401 }))
        vi.stubGlobal('fetch', fetch)
        const onUnauthorized = vi.fn().mockResolvedValue('new-token')
        const api = new ApiClient('test', { onUnauthorized })

        await expect(api.decideExternalFile(sessionId, token, true)).rejects.toThrow('Session expired')
        expect(fetch).toHaveBeenCalledExactlyOnceWith(`/api/sessions/${sessionId}/external-file/decide`, expect.objectContaining({
            method: 'POST', redirect: 'error', body: JSON.stringify({ token, approve: true }),
        }))
        expect(onUnauthorized).not.toHaveBeenCalled()
    })
})
