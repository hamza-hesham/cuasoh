import type { SubAgentInfo, SubAgentStatus } from "./types.js";
import { taskManager } from "../shell/ShellTaskManager.js";

class SubAgentManager {
    private agents = new Map<string, SubAgentInfo>();
    private abortControllers = new Map<string, AbortController>();
    private waiters = new Map<string, Array<(info: SubAgentInfo) => void>>();
    private listeners = new Set<() => void>();
    private counter = 0;

    generateId(): string {
        return `sa-${++this.counter}`;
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
