export type SubAgentStatus = 'running' | 'done' | 'error' | 'aborted';
export type SubAgentPermissions = 'read_only' | 'full';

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
}
