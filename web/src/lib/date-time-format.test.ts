import { describe, expect, it, vi } from 'vitest'
import { formatLocalDateTime } from './date-time-format'

describe('cached timestamp formatting', () => {
    it.each(['en-US', 'zh-CN', 'ru', 'ja'])('preserves local date and time output for %s', locale => {
        const date = new Date('2026-12-09T12:34:56Z')
        for (const options of [
            { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' },
            { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' },
            { year: 'numeric', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', second: '2-digit' },
        ] satisfies Intl.DateTimeFormatOptions[]) {
            const expected = options.month
                ? date.toLocaleString(locale, options)
                : date.toLocaleTimeString(locale, options)
            expect(formatLocalDateTime(date, options, locale)).toBe(expected)
        }
    })

    it('reuses formatters across timestamps while preserving seconds and invalid dates', async () => {
        vi.resetModules()
        const OriginalFormatter = Intl.DateTimeFormat
        const construct = vi.spyOn(Intl, 'DateTimeFormat').mockImplementation(function (locales, options) {
            return new OriginalFormatter(locales, options)
        })
        try {
            const { formatLocalDateTime: format } = await import('./date-time-format')
            const options = { hour: 'numeric', minute: '2-digit', second: '2-digit' } satisfies Intl.DateTimeFormatOptions
            expect(format(new Date('2026-12-09T12:34:56Z'), options, 'en-US')).not.toBe(format(new Date('2026-12-09T12:34:57Z'), options, 'en-US'))
            expect(construct).toHaveBeenCalledTimes(1)
            expect(format(new Date(NaN), options)).toBe('Invalid Date')
        } finally { construct.mockRestore() }
    })
})
