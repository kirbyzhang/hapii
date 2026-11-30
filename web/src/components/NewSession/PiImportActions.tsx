import type { LocalSessionListItem } from '@/lib/localSessionImport'
import { getFlavorLabel } from '@hapi/protocol'
import { useTranslation } from '@/lib/use-translation'
import { LocalSessionImportActions } from './LocalSessionImportActions'

/** History import actions for either Pi RPC runtime. */
export function PiImportActions(props: {
    flavor: 'pi' | 'omp'
    selectedSession: LocalSessionListItem | null
    isLoading: boolean
    isDisabled: boolean
    error: string | null
    onChooseHistory: () => void
    onClear: () => void
}) {
    const { t } = useTranslation()
    const agent = getFlavorLabel(props.flavor)
    return (
        <LocalSessionImportActions
            labels={{
                inlineTitle: t('piImport.inline.title', { agent }),
                inlineDescription: t('piImport.inline.description', { agent }),
                inlineClear: t('piImport.inline.clear'),
                inlineChoose: t('piImport.inline.choose'),
                loading: t('piImport.loading', { agent })
            }}
            selectedSession={props.selectedSession}
            isLoading={props.isLoading}
            isDisabled={props.isDisabled}
            error={props.error}
            onChooseHistory={props.onChooseHistory}
            onClear={props.onClear}
        />
    )
}
