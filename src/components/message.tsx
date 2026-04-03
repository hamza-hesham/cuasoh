import { Box, Text } from "ink";
import { appState } from "../state.js";

export function UserMessage({ content }: { content: string }) {
    return (
        <Box flexDirection="column" marginBottom={1}>
            <Text color="blue" bold>You:</Text>
            <Text wrap="wrap">{content}</Text>
        </Box>
    );
}

export function AssistantMessage({ content }: { content: string }) {
    return (
        <Box flexDirection="column" marginBottom={1}>
            <Box
                borderLeft borderBottom={false} borderRight={false} borderTop={false}
                borderStyle={"bold"}
                borderColor={"magenta"}
                backgroundColor={"blackBright"}
                paddingX={1} paddingY={1}>
                <Text wrap="wrap">{content}</Text>
            </Box>
            <Box flexDirection="row" gap={1}>
                <Text color="blackBright">{appState.model}</Text>
                <Text color="blackBright">{new Date().toLocaleString("en-US", { hour: "2-digit", minute: "2-digit" })}</Text>
            </Box>
        </Box>
    );
}
