type OmpModel = {
    provider?: unknown;
    api?: unknown;
    identity?: unknown;
    serviceTiers?: unknown;
};

export function supportsOmpFastMode(model?: OmpModel): boolean {
    if (!model) return false;
    const { provider, api, identity, serviceTiers } = model;
    if (api === 'openai-codex-responses' && Array.isArray(serviceTiers)
        && serviceTiers.length > 0 && !serviceTiers.includes('priority')) return false;

    const modelClass = identity && typeof identity === 'object' && 'class' in identity ? identity.class : undefined;
    if (provider === 'openrouter') return modelClass === 'openai' || modelClass === 'gemini';
    if (provider === 'openai' || provider === 'openai-codex') return true;
    if (api === 'anthropic-messages') return provider === 'anthropic';
    if (provider === 'google' || provider === 'google-vertex') return true;

    // OMP recognises custom OpenAI-compatible relays through the model's
    // identity. Fireworks and Copilot do not accept this session control.
    return provider !== 'fireworks' && provider !== 'github-copilot' && modelClass === 'openai'
        && (api === 'openai-completions' || api === 'openai-responses' || api === 'openai-codex-responses');
}
