import type { DecryptedMessage } from '../src/types/api'

// Oldest first. Preserve the mix at each paging boundary, not just the
// overall proportions: the newest 200 entries contain unusually long replies.
const segments = [
    { tools: [188, 64, 16, 10, 11, 32, 2, 1], results: 313, usage: 318, reasoning: 153, replies: 36, prompts: 20, events: 2, replyBytes: 2700, resultBytes: 2350, bashBytes: 23800 },
    { tools: [54, 27, 10, 2, 5, 10, 0, 0], results: 108, usage: 111, reasoning: 59, replies: 9, prompts: 3, events: 2, replyBytes: 4000, resultBytes: 1100, bashBytes: 22400 },
    { tools: [30, 15, 2, 1, 2, 7, 1, 0], results: 57, usage: 59, reasoning: 15, replies: 6, prompts: 3, events: 2, replyBytes: 4000, resultBytes: 1350, bashBytes: 22300 },
    { tools: [26, 4, 4, 10, 4, 8, 1, 1], results: 54, usage: 54, reasoning: 9, replies: 11, prompts: 6, events: 8, replyBytes: 9450, resultBytes: 1700, bashBytes: 25600 }
]
const names = ['bash', 'wait', 'write', 'read', 'edit', 'todo', 'request_user_input', 'web_search']
const paragraph = 'Review the **component** and compare the `render` result with the previous run.\n\n'
const code = '```ts\nconst selected = items.filter(item => item.visible)\n```\n\n'

export function buildToolHistory(): DecryptedMessage['content'][] {
    const messages: DecryptedMessage['content'][] = []
    const codex = (data: Record<string, unknown>) => {
        messages.push({ role: 'agent', content: { type: 'codex', data } })
    }
    for (const segment of segments) {
        const tools = segment.tools.flatMap((count, index) => Array.from({ length: count }, (_, i) => ({
            name: names[index], position: (i + 0.5) / count
        }))).sort((a, b) => a.position - b.position)
        // Spread each type deterministically over tool calls; keep results paired.
        for (const [i, { name }] of tools.entries()) {
            const due = (count: number) => Math.ceil((i + 1) * count / tools.length) - Math.ceil(i * count / tools.length)
            if (due(segment.prompts)) messages.push({ role: 'user', content: { type: 'text', text: `Check the changes in module ${messages.length}.` } })
            if (due(segment.reasoning)) codex({ type: 'reasoning', message: paragraph.repeat(2) })
            const callId = `call-${messages.length}`
            const path = `/project/src/module-${i}.ts`
            const input = name === 'bash' ? { command: `cat ${path}\n` + '# inspect module\n'.repeat(34) }
                : name === 'write' || name === 'edit' ? { path, content: code.repeat(46) }
                : name === 'read' ? { path } : { task: `Check ${path}` }
            // Large transport metadata must not become a 25 KB visible command.
            codex({ type: 'tool-call', name, callId, input, metadata: 'x'.repeat(name === 'bash' ? segment.bashBytes - 800 : 200) })
            if (due(segment.results)) codex({ type: 'tool-call-result', callId, output: 'module result\n'.repeat(Math.floor(segment.resultBytes / 14)) })
            for (let n = due(segment.usage); n > 0; n--) {
                codex({ type: 'token_count', info: { total: { inputTokens: 2000 + i, outputTokens: 90 }, modelContextWindow: 128000 } })
            }
            if (due(segment.replies)) {
                const section = paragraph.repeat(8) + code
                codex({ type: 'message', message: `## Review ${i}\n\n` + section.repeat(Math.round(segment.replyBytes / section.length)) })
            }
            if (due(segment.events)) messages.push({ role: 'agent', content: { type: 'event', data: { type: 'message', message: 'Checked module' } } })
        }
    }
    return messages
}
