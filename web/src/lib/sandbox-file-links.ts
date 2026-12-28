/** Reserve even obfuscated sandbox schemes instead of launching a custom URI. */
export function isSandboxFileHref(value: string): boolean {
    let prefix = value.trimStart()
    for (let pass = 0; pass < 2; pass++) {
        const colon = prefix.indexOf(':')
        if (colon >= 0) prefix = prefix.slice(0, colon + 1)
        // Decode valid runs independently so a malformed escape in a later
        // path cannot prevent recognizing the scheme (including UTF-8 spaces).
        prefix = prefix.replace(/(?:%[0-9a-f]{2})+/gi, encoded => {
            const bytes = Uint8Array.from(encoded.slice(1).split('%'), byte => parseInt(byte, 16))
            return new TextDecoder().decode(bytes)
        })
    }
    const colon = prefix.indexOf(':')
    return colon >= 0 && prefix.slice(0, colon).replace(/[\u0000-\u0020\u007f\s]/g, '').toLowerCase() === 'sandbox'
}

/** Decode a local absolute path without accepting URI authorities or traversal. */
export function decodeSandboxFileHref(value: string): string | null {
    if (!/^sandbox:/i.test(value)) return null
    const rawPath = value.slice('sandbox:'.length)
    if (!rawPath.startsWith('/') || rawPath.startsWith('//') || /[?#]/.test(rawPath)) return null
    let path: string
    try {
        path = decodeURIComponent(rawPath)
    } catch {
        return null
    }
    if (/[\u0000-\u001f\u007f\\]/.test(path)) return null
    const segments = path.slice(1).split('/')
    if (segments.some(segment => !segment || segment === '.' || segment === '..')) return null
    return path
}
