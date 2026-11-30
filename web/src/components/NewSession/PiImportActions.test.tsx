import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { PiImportActions } from './PiImportActions'

vi.mock('@/lib/use-translation', () => ({
    useTranslation: () => ({ t: (key: string, params?: { agent?: string }) => params?.agent ? `${key} ${params.agent}` : key })
}))

describe('PiImportActions', () => {
    it.each([['pi', 'Pi'], ['omp', 'Oh My Pi']] as const)('opens the local %s history picker', (flavor, agent) => {
        const onChooseHistory = vi.fn()
        render(
            <PiImportActions
                flavor={flavor}
                selectedSession={null}
                isLoading={false}
                isDisabled={false}
                error={null}
                onChooseHistory={onChooseHistory}
                onClear={vi.fn()}
            />
        )

        expect(screen.getByText(`piImport.inline.title ${agent}`)).toBeVisible()
        fireEvent.click(screen.getByRole('button', { name: 'piImport.inline.choose' }))
        expect(onChooseHistory).toHaveBeenCalledOnce()
    })
})
