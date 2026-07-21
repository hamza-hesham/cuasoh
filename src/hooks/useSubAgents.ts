import { useState, useEffect } from 'react';
import type { SubAgentInfo } from '../tools/subagent/types.js';
import { subAgentManager } from '../tools/subagent/manager.js';

export function useSubAgents(): SubAgentInfo[] {
    const [agents, setAgents] = useState<SubAgentInfo[]>([]);

    useEffect(() => {
        const update = () => setAgents([...subAgentManager.getAll()]);
        update();
        return subAgentManager.subscribe(update);
    }, []);

    return agents;
}
