import { Box, Text } from "ink";
import { type SubAgentState } from "../state/UIProvider.js";
import Spinner from "ink-spinner"

export default function SubAgentPanel({ subAgentState }: { subAgentState: SubAgentState | null }) {
    if (!subAgentState || !subAgentState.isRunning) return null;
    const { isRunning, type, messages } = subAgentState;

    return (
        <Box flexDirection="column" gap={1} height={3}>
            <Box flexDirection="row" gap={2}>
                <Text color={"magenta"}>
                    <Spinner type="toggle9" />
                </Text>
                <Text>Running {type} sub-agent</Text>
            </Box>
            <Text>{messages?.content.split("\n")[0]}</Text>
        </Box>
    );
}