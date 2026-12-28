import { describe, expect, it } from 'vitest'
import { decodeSandboxFileHref, isSandboxFileHref } from './sandbox-file-links'

describe('sandbox file references', () => {
    it('recognizes sandbox scheme variants independently of a malformed path', () => {
        for (const href of [
            'sandbox:/workspace/report.pdf',
            's%61ndbox:report%ZZ.pdf',
            's%2561ndbox%253Areport%ZZ.pdf:tail',
            'san\t db ox:/workspace/report.pdf',
            '%C2%A0sandbox:report%ZZ.pdf',
            's%61ndbox%3A%C3%28notes.pdf:tail',
        ]) expect(isSandboxFileHref(href)).toBe(true)
        expect(isSandboxFileHref('https://example.com/sandbox:report.pdf')).toBe(false)
        expect(isSandboxFileHref('sandbox.pdf')).toBe(false)
    })

    it('decodes an absolute artifact path once, including Unicode and filename punctuation', () => {
        expect(decodeSandboxFileHref('sandbox:/workspace/%E5%A0%B1%E5%91%8A%20v1%23final.pdf'))
            .toBe('/workspace/報告 v1#final.pdf')
        expect(decodeSandboxFileHref('SANDBOX:/workspace/100%25.pdf')).toBe('/workspace/100%.pdf')
        expect(decodeSandboxFileHref('sandbox:/workspace/%252e%252e/report.pdf'))
            .toBe('/workspace/%2e%2e/report.pdf')
    })

    it.each([
        'https://example.com/report.pdf',
        'sandbox:report.pdf',
        'sandbox://host/workspace/report.pdf',
        'sandbox:/',
        'sandbox:/workspace//report.pdf',
        'sandbox:/workspace/../secret.pdf',
        'sandbox:/workspace/%2e%2e/secret.pdf',
        'sandbox:/workspace/%2f..%2fsecret.pdf',
        'sandbox:/workspace/./report.pdf',
        'sandbox:/workspace/%5c..%5csecret.pdf',
        'sandbox:/workspace/report.pdf?download=1',
        'sandbox:/workspace/report.pdf#page=1',
        'sandbox:/workspace/%00report.pdf',
        'sandbox:/workspace/%0areport.pdf',
        'sandbox:/workspace/bad%encoding.pdf',
    ])('rejects ambiguous or malformed references: %s', href => {
        expect(decodeSandboxFileHref(href)).toBeNull()
    })
})
