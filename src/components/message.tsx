import { Text } from "terminui/jsx";
import { Color } from "terminui";

export function UserMessage({ content }: { content: string }) {
    return <Text text={content} />
}

export function AssistantMessage({ content }: { content: string }) {
    return <Text text={`${content}`} border={true} bg={Color.Red} />
}
