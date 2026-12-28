import { z } from 'zod';

export type OmpGoalCommand =
    | { type: 'goal'; op: 'create'; objective: string; token_budget?: number }
    | { type: 'goal'; op: 'get' | 'pause' | 'resume' | 'drop' };

export const OMP_GOAL_HELP = [
    '/goal [--budget N] <objective> — start a persistent Oh My Pi goal',
    '/goal — show progress',
    '/goal pause | resume | drop — manage the goal (clear also drops it)',
].join('\n');

export function parseOmpGoal(args: string): OmpGoalCommand | { type: 'goal-help' } {
    if (!args || /^(show|get|status)$/i.test(args)) return { type: 'goal', op: 'get' };
    if (/^(drop|clear)$/i.test(args)) return { type: 'goal', op: 'drop' };
    if (/^pause$/i.test(args)) return { type: 'goal', op: 'pause' };
    if (/^resume$/i.test(args)) return { type: 'goal', op: 'resume' };
    // Never start paid work for an incomplete control command or malformed budget.
    if (/^(?:pause|resume|drop|clear|budget|help)(?:\s|$)/i.test(args)) return { type: 'goal-help' };
    const objective = args.replace(/^set(?:\s+|$)/i, '').trim();
    if (!objective) return { type: 'goal-help' };
    if (!objective.startsWith('--')) return { type: 'goal', op: 'create', objective };
    const budget = /^--budget(?:=|\s+)(\d+)\s+([\s\S]+)$/i.exec(objective);
    if (!budget || !Number.isSafeInteger(Number(budget[1])) || Number(budget[1]) <= 0) return { type: 'goal-help' };
    return { type: 'goal', op: 'create', token_budget: Number(budget[1]), objective: budget[2] };
}

const goalSchema = z.object({
    objective: z.string().min(1),
    status: z.enum(['active', 'paused', 'budget-limited', 'complete', 'dropped']),
    tokensUsed: z.number().nonnegative(),
    tokenBudget: z.number().positive().optional(),
    timeUsedSeconds: z.number().nonnegative(),
    createdAt: z.number(),
    updatedAt: z.number(),
});
export const OmpGoalResult = z.object({ goal: goalSchema.nullable() });
type Goal = z.infer<typeof goalSchema>;

export function formatOmpGoal(goal: Goal | null): string {
    if (!goal || goal.status === 'dropped') return 'No current Oh My Pi goal.';
    const budget = goal.tokenBudget === undefined ? '' : ` / ${goal.tokenBudget}`;
    return `Goal (${goal.status}): ${goal.objective}\nTokens: ${goal.tokensUsed}${budget} · ${goal.timeUsedSeconds}s`;
}

/** Project native goal snapshots onto the same status panel as Codex. */
export class OmpGoals {
    private threadId?: string;
    private previous?: Goal | null;
    // A scheduled native continuation can settle without ever emitting agent_start.
    awaitingStart = false;

    constructor(private readonly emit: (message: unknown) => void) {}

    get supported(): boolean { return this.threadId !== undefined; }

    sync(threadId: string, state: unknown, scheduled = false): void {
        if (state === undefined) return; // Older OMP lacks the goal RPC.
        if (this.threadId !== threadId) this.previous = undefined;
        this.threadId = threadId;
        if (scheduled && OmpGoalResult.safeParse(state).data?.goal?.status === 'active') this.awaitingStart = true;
        // A completed goal is journaled and removed at agent_end. Keep the
        // terminal snapshot visible until another goal or user turn replaces it.
        if (state === null && (!this.previous || this.previous.status === 'complete')) return;
        this.observe(state === null ? { goal: null } : state);
    }

    observe(event: unknown): void {
        if (!this.threadId) return;
        const parsed = OmpGoalResult.safeParse(event);
        if (!parsed.success) return;
        const goal = parsed.data.goal;
        if (!goal || goal.status === 'dropped') {
            if (this.previous !== null) this.emit({ type: 'thread_goal_cleared', threadId: this.threadId });
            this.previous = null;
            return;
        }
        if (JSON.stringify(this.previous) === JSON.stringify(goal)) return;
        this.previous = goal;
        this.emit({
            type: 'thread_goal_updated',
            threadId: this.threadId,
            goal: { ...goal, threadId: this.threadId, status: goal.status === 'budget-limited' ? 'budgetLimited' : goal.status },
        });
    }
}
