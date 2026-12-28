import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import type { PrepareExternalFileResponse } from '@hapi/protocol'
import { apiErrorMessage, type ApiClient } from '@/api/client'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog'
import { useAppContext } from '@/lib/app-context'
import { formatFileSize } from '@/lib/file-metadata'
import { useTranslation } from '@/lib/use-translation'
import { cn } from '@/lib/utils'

type PreparedFile = Extract<PrepareExternalFileResponse, { success: true }>
type DialogView =
    | { status: 'preparing' }
    | { status: 'ready' | 'downloading'; preview: PreparedFile }
    | { status: 'error'; message: string }

type DownloadAttempt = {
    api: ApiClient
    sessionId: string
    token?: string
    downloading?: boolean
}

function cancelGrant(attempt: DownloadAttempt, token: string): void {
    // A disconnected client may be unable to cancel. The runner also expires the grant.
    void attempt.api.decideExternalFile(attempt.sessionId, token, false).catch(() => undefined)
}

function displayPath(path: string): string {
    // Keep a filename's direction overrides from changing the apparent path or suffix.
    return path.replace(/[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g,
        character => `\\u${character.charCodeAt(0).toString(16).padStart(4, '0')}`)
}

export function ExternalFileDownloadLink({ sessionId, path, children, className }: {
    sessionId: string
    path: string
    children: ReactNode
    className?: string
}) {
    const { api } = useAppContext()
    const { t } = useTranslation()
    const [view, setView] = useState<DialogView | null>(null)
    const activeAttempt = useRef<DownloadAttempt | null>(null)
    const cancelButton = useRef<HTMLButtonElement>(null)

    const release = useCallback(() => {
        const attempt = activeAttempt.current
        activeAttempt.current = null
        if (attempt?.token) cancelGrant(attempt, attempt.token)
    }, [])
    useEffect(() => release, [release])

    const close = () => {
        if (activeAttempt.current?.downloading) return
        release()
        setView(null)
    }

    const prepare = async () => {
        if (activeAttempt.current) return
        const attempt: DownloadAttempt = { api, sessionId }
        activeAttempt.current = attempt
        setView({ status: 'preparing' })
        try {
            const result = await api.prepareExternalFile(sessionId, path)
            if (activeAttempt.current !== attempt) {
                if (result.success) cancelGrant(attempt, result.file.token)
                return
            }
            if (!result.success) {
                setView({ status: 'error', message: result.error })
                return
            }
            attempt.token = result.file.token
            setView({ status: 'ready', preview: result })
        } catch (error) {
            if (activeAttempt.current === attempt) {
                setView({ status: 'error', message: apiErrorMessage(error, t('files.directories.download.error.default')) })
            }
        }
    }

    const download = async () => {
        const attempt = activeAttempt.current
        if (view?.status !== 'ready' || !attempt?.token || attempt.token !== view.preview.file.token) return
        const token = attempt.token
        attempt.token = undefined
        attempt.downloading = true
        const preview = view.preview
        setView({ status: 'downloading', preview })
        try {
            const result = await attempt.api.decideExternalFile(attempt.sessionId, token, true)
            if (activeAttempt.current !== attempt) return
            if (!result.success) {
                setView({ status: 'error', message: result.error })
                return
            }
            if (!('ticket' in result) || typeof result.ticket !== 'string' || !result.ticket
                || result.fileName !== preview.file.fileName || result.size !== preview.file.size) {
                setView({ status: 'error', message: t('files.directories.download.error.default') })
                return
            }
            attempt.api.downloadExternalFile(result.ticket)
            release()
            setView(null)
        } catch (error) {
            if (activeAttempt.current === attempt) {
                setView({ status: 'error', message: apiErrorMessage(error, t('files.directories.download.error.default')) })
            }
        } finally {
            attempt.downloading = false
        }
    }

    const preview = view?.status === 'ready' || view?.status === 'downloading' ? view.preview : null
    const downloading = view?.status === 'downloading'

    return (
        <Dialog open={view !== null} onOpenChange={open => open ? void prepare() : close()}>
            <DialogTrigger asChild>
                <button
                    type="button"
                    title={displayPath(path)}
                    className={cn('aui-md-a cursor-pointer break-all text-left font-medium text-[var(--app-link)] underline decoration-[color:var(--app-link-muted)] underline-offset-3', className)}
                >
                    {children}
                </button>
            </DialogTrigger>
            <DialogContent
                className="max-h-[90dvh] max-w-lg overflow-y-auto"
                closeButtonClassName={downloading ? 'hidden' : undefined}
                onEscapeKeyDown={event => { if (downloading) event.preventDefault() }}
                onInteractOutside={event => { if (downloading) event.preventDefault() }}
                onOpenAutoFocus={event => {
                    event.preventDefault()
                    cancelButton.current?.focus()
                }}
            >
                <DialogHeader>
                    <DialogTitle>{t('dialog.externalFile.title')}</DialogTitle>
                    <DialogDescription>{t('dialog.externalFile.description')}</DialogDescription>
                </DialogHeader>
                <dl className="mt-3 space-y-3 rounded-lg border border-[var(--app-border)] bg-[var(--app-subtle-bg)] p-3 text-sm">
                    {preview && <div>
                        <dt className="font-medium">{t('dialog.externalFile.machine')}</dt>
                        <dd className="break-all">{preview.machineName ?? preview.machineId ?? t('dialog.externalFile.unknownMachine')}</dd>
                    </div>}
                    <div>
                        <dt className="font-medium">{t('dialog.externalFile.path')}</dt>
                        <dd className="break-all whitespace-pre-wrap font-mono"><bdi dir="ltr">{displayPath(preview?.file.path ?? path)}</bdi></dd>
                    </div>
                    {preview && preview.file.path !== path && <div>
                        <dt className="font-medium">{t('dialog.externalFile.requestedPath')}</dt>
                        <dd className="break-all whitespace-pre-wrap font-mono"><bdi dir="ltr">{displayPath(path)}</bdi></dd>
                    </div>}
                    {preview && <div>
                        <dt className="font-medium">{t('dialog.externalFile.size')}</dt>
                        <dd>{formatFileSize(preview.file.size)}</dd>
                    </div>}
                </dl>
                {view?.status === 'preparing' && <p className="mt-3 text-sm text-[var(--app-hint)]" role="status">{t('dialog.externalFile.preparing')}</p>}
                {view?.status === 'error' && <div className="mt-3 break-words text-sm text-red-600 dark:text-red-400" role="alert">
                    <p>{view.message}</p>
                    <p>{t('dialog.externalFile.tryAgain')}</p>
                </div>}
                <div className="mt-4 flex flex-wrap justify-end gap-2">
                    <Button type="button" variant="secondary" ref={cancelButton} onClick={close} disabled={downloading}>
                        {t(view?.status === 'error' ? 'button.close' : 'button.cancel')}
                    </Button>
                    <Button type="button" onClick={() => void download()} disabled={view?.status !== 'ready'}>
                        {t(downloading ? 'dialog.externalFile.downloading' : 'dialog.externalFile.download')}
                    </Button>
                </div>
            </DialogContent>
        </Dialog>
    )
}
