export type SubAgentStatus = 'running' | 'done' | 'error' | 'aborted';
export type SubAgentPermissions = 'read_only' | 'full';

export interface SubAgentUsage {
    /** Uncached prompt tokens billed to this subagent. */
    tokensIn: number;
    tokensOut: number;
    tokensCache: number;
    tokensCacheWrite?: number | undefined;
    costUsd?: number | undefined;
    /** Number of LLM iterations that reported usage. */
    turns: number;
}

export interface SubAgentInfo {
    id: string;
    role: string;
    prompt: string;
    permissions: SubAgentPermissions;
    status: SubAgentStatus;
    result?: string;
    error?: string;
    startTime: number;
    endTime?: number;
    currentTool?: string | null;
    lastMessage?: string;
    usage?: SubAgentUsage | undefined;
}
