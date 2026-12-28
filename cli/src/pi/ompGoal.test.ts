import { describe, expect, it, vi } from 'vitest';
import { OmpGoals, formatOmpGoal } from './ompGoal';
import { parsePiSpecialCommand } from './specialCommands';

describe('Oh My Pi goals', () => {
    it('only intercepts the goal command in OMP', () => {
        expect(parsePiSpecialCommand('/goal fix tests')).toBeNull();
        expect(parsePiSpecialCommand('/goal.md', 'omp')).toBeNull();
        expect(parsePiSpecialCommand('/GOAL Fix Tests\nThen verify', 'omp'))
            .toEqual({ type: 'goal', op: 'create', objective: 'Fix Tests\nThen verify' });
        expect(parsePiSpecialCommand('/goal --budget 5000 Fix Tests', 'omp'))
            .toEqual({ type: 'goal', op: 'create', objective: 'Fix Tests', token_budget: 5000 });
        expect(parsePiSpecialCommand('/goal set pause', 'omp')).toEqual({ type: 'goal', op: 'create', objective: 'pause' });
    });

    it.each([['', 'get'], ['show', 'get'], ['status', 'get'], ['pause', 'pause'], ['resume', 'resume'],
        ['clear', 'drop'], ['drop', 'drop']])('routes /goal %s to %s', (arg, op) => {
        expect(parsePiSpecialCommand('/goal ' + arg, 'omp')).toEqual({ type: 'goal', op });
    });

    it.each(['--budget 0 objective', '--budget -1 objective', '--budget 300', '--budget 1.5 task', 'budget 2', 'set', 'pause now'])
    ('does not launch a goal for invalid arguments (%s)', arg => {
        expect(parsePiSpecialCommand('/goal ' + arg, 'omp')).toEqual({ type: 'goal-help' });
    });

    it('restores a paused goal, maps budget limits, and keeps completion through the final null snapshot', () => {
        const send = vi.fn();
        const goals = new OmpGoals(send);
        const goal = { objective: 'Test', status: 'paused', tokensUsed: 20, tokenBudget: 50, timeUsedSeconds: 2, createdAt: 1, updatedAt: 2 } as const;
        goals.sync('thread', { enabled: false, goal });
        goals.observe({ goal });
        goals.observe({ goal: { status: 'active' } });
        expect(send).toHaveBeenCalledTimes(1);
        expect(formatOmpGoal(goal)).toContain('20 / 50');
        goals.observe({ goal: { ...goal, status: 'budget-limited' } });
        expect(send).toHaveBeenLastCalledWith(expect.objectContaining({ goal: expect.objectContaining({ status: 'budgetLimited' }) }));
        goals.observe({ goal: { ...goal, status: 'complete' } });
        goals.sync('thread', null);
        expect(send).toHaveBeenLastCalledWith(expect.objectContaining({ goal: expect.objectContaining({ status: 'complete' }) }));
        goals.observe({ goal: { ...goal, status: 'dropped' } });
        goals.observe({ goal: null });
        expect(send).toHaveBeenCalledTimes(4);
        expect(send).toHaveBeenLastCalledWith({ type: 'thread_goal_cleared', threadId: 'thread' });
    });
});
