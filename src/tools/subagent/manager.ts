import { randomUUID } from "crypto";
import type { SubAgentInfo, SubAgentStatus, SubAgentUsage } from "./types.js";
import { taskManager } from "../shell/ShellTaskManager.js";

export class SubAgentManager {
    private agents = new Map<string, SubAgentInfo>();
    private abortControllers = new Map<string, AbortController>();
    private waiters = new Map<string, Array<(info: SubAgentInfo) => void>>();
    private listeners = new Set<() => void>();

    generateId(): string {
        let id: string;
        do {
            id = `sa-${randomUUID().slice(0, 8)}`;
        } while (this.agents.has(id));
        return id;
    }

    register(info: SubAgentInfo): void {
        this.agents.set(info.id, info);
        this.notify();
    }

    update(id: string, updates: Partial<SubAgentInfo>): void {
        const agent = this.agents.get(id);
        if (!agent) return;

        Object.assign(agent, updates);
        this.notify();

        const status = updates.status;
        if (status === 'done' || status === 'error' || status === 'aborted') {
            const pending = this.waiters.get(id);
            if (pending) {
                for (const resolve of pending) {
                    resolve(agent);
                }
                this.waiters.delete(id);
            }
        }
    }

    get(id: string): SubAgentInfo | undefined {
        return this.agents.get(id);
    }

    /**
     * Accumulates token usage for a single subagent.
     *
     * Providers report cached input as part of the prompt token count, so the
     * cached portion is split out to keep the uncached total honest. A new
     * usage object is always passed to `update` because the agent record is
     * mutated in place and subscribers re-render on identity change.
     *
     * @param id - ID of the subagent that consumed the tokens.
     * @param delta - Raw usage for one LLM iteration.
     */
    addUsage(
        id: string,
        delta: {
            prompt: number;
            completion: number;
            cached: number;
            cacheWrite?: number | undefined;
            costUsd?: number | undefined;
        }
    ): void {
        const agent = this.agents.get(id);
        if (!agent) return;

        const cached = Math.max(0, delta.cached || 0);
        const cacheWrite = Math.max(0, delta.cacheWrite || 0);
        const uncached = Math.max(0, (delta.prompt || 0) - cached - cacheWrite);
        const previous = agent.usage;
        const prevCost = previous?.costUsd;
        const nextCost =
            delta.costUsd !== undefined && Number.isFinite(delta.costUsd)
                ? (prevCost ?? 0) + delta.costUsd
                : prevCost;

        const usage: SubAgentUsage = {
            tokensIn: (previous?.tokensIn ?? 0) + uncached,
            tokensOut: (previous?.tokensOut ?? 0) + (delta.completion || 0),
            tokensCache: (previous?.tokensCache ?? 0) + cached,
            ...(cacheWrite > 0 || (previous?.tokensCacheWrite ?? 0) > 0
                ? { tokensCacheWrite: (previous?.tokensCacheWrite ?? 0) + cacheWrite }
                : {}),
            ...(nextCost !== undefined ? { costUsd: nextCost } : {}),
            turns: (previous?.turns ?? 0) + 1,
        };

        this.update(id, { usage });
    }

    getAll(): SubAgentInfo[] {
        return Array.from(this.agents.values());
    }

    waitFor(id: string): Promise<SubAgentInfo> {
        const agent = this.agents.get(id);
        if (agent && agent.status !== 'running') {
            return Promise.resolve(agent);
        }
        return new Promise((resolve) => {
            const pending = this.waiters.get(id) || [];
            pending.push(resolve);
            this.waiters.set(id, pending);
        });
    }

    setAbortController(id: string, controller: AbortController): void {
        this.abortControllers.set(id, controller);
    }

    abort(id: string): boolean {
        const agent = this.agents.get(id);
        if (!agent || agent.status !== 'running') return false;

        const controller = this.abortControllers.get(id);
        if (controller) {
            controller.abort();
            this.abortControllers.delete(id);
        }
        taskManager.killTasksByOwner(id);
        this.update(id, { status: 'aborted', endTime: Date.now(), currentTool: null });
        return true;
    }

    subscribe(listener: () => void): () => void {
        this.listeners.add(listener);
        return () => { this.listeners.delete(listener); };
    }

    private notify(): void {
        for (const listener of this.listeners) {
            listener();
        }
    }
}

export const subAgentManager = new SubAgentManager();
