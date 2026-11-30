import type { LocalSessionListItem } from '@/lib/localSessionImport'
import { getFlavorLabel } from '@hapi/protocol'
import { useTranslation } from '@/lib/use-translation'
import { LocalSessionImportDialog } from '@/components/LocalSessionImportDialog'

/** History picker for either Pi RPC runtime. */
export function PiSessionImportDialog(props: {
    flavor: 'pi' | 'omp'
    isOpen: boolean
    onClose: () => void
    sessions: LocalSessionListItem[]
    currentSessionId: string | null
    currentWorkDirectory?: string | null
    onConfirm: (sessionIds: string[]) => Promise<void>
    isPending: boolean
    isLoading: boolean
}) {
    const { t } = useTranslation()
    const agent = getFlavorLabel(props.flavor)
    return (
        <LocalSessionImportDialog
            isOpen={props.isOpen}
            onClose={props.onClose}
            sessions={props.sessions}
            currentSessionId={props.currentSessionId}
            currentWorkDirectory={props.currentWorkDirectory}
            onConfirm={props.onConfirm}
            isPending={props.isPending}
            isLoading={props.isLoading}
            labels={{
                title: t('piImport.dialog.title', { agent }),
                description: t('piImport.dialog.description', { agent }),
                concurrentWarning: t('piImport.dialog.concurrentWarning', { agent }),
                loading: t('piImport.loading', { agent }),
                empty: t('piImport.empty', { agent }),
                selectedCount: t('piImport.selectedCount'),
                clearAll: t('piImport.clearAll'),
                selectAll: t('piImport.selectAll'),
                allDirectories: t('piImport.allDirectories'),
                search: t('piImport.search'),
                imported: t('piImport.imported'),
                needsAttention: t('piImport.needsAttention'),
                messages: t('piImport.messages'),
                importing: t('piImport.importing'),
                confirm: t('piImport.confirm'),
                cancel: t('button.cancel')
            }}
        />
    )
}
