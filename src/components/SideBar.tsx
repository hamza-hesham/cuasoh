import { Box, Text } from "ink";
import { useSession } from "../state/SessionProvider.js";
import { Task } from "./Tasks.js";

export interface SideBarProps {
    sessionTokens?: {
        input: number;
        output: number;
        total: number;
    };
}

export default function SideBar({ sessionTokens }: SideBarProps) {
    const tokensDisplay = sessionTokens
        ? `${sessionTokens.total.toLocaleString()} Tokens
(${sessionTokens.input.toLocaleString()} in, ${sessionTokens.output.toLocaleString()} out)`
        : "0 Tokens";

    const { session } = useSession()

    return (
        <Box height="100%" padding={1} minWidth={36} backgroundColor="#242424ff" justifyContent="space-between" flexDirection="column">
            <Box flexDirection="column">
                <Text bold backgroundColor="green" underline>Lite Code</Text>
                <Text>{tokensDisplay}</Text>
            </Box>
            <Box flexDirection="column">
                <Text>
                    Tasks
                </Text>
                {session.tasks.map((task) => (
                    <Task task={task} />
                ))}
            </Box>
            <Box>
                <Text>
                    SessionId: {session.id}
                </Text>
            </Box>

        </Box>
    );
}