const formatters = new Map<string, Intl.DateTimeFormat>()
const MAX_FORMATTERS = 32

/** Reuse the ICU formatter instead of constructing it for every message render. */
export function formatLocalDateTime(date: Date, options: Intl.DateTimeFormatOptions, locale?: string): string {
    if (Number.isNaN(date.getTime())) return date.toString()
    // Offsets keep local timestamps correct if the system timezone changes.
    // None of these timestamp formats display a timezone name.
    const key = JSON.stringify([locale, date.getTimezoneOffset(), options])
    let formatter = formatters.get(key)
    if (!formatter) {
        formatter = new Intl.DateTimeFormat(locale, options)
        if (formatters.size >= MAX_FORMATTERS) {
            const oldest = formatters.keys().next().value
            if (oldest !== undefined) formatters.delete(oldest)
        }
        formatters.set(key, formatter)
    }
    return formatter.format(date)
}
