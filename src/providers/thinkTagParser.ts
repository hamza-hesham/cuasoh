export interface ThinkTagParserResult {
    thinking?: string;
    content?: string;
}

/**
 * Streaming parser that detects and strips <think>...</think> blocks from an LLM stream.
 * Emits thinking chunks when inside <think> and content chunks when outside.
 * Safely handles tag boundaries split across arbitrary chunk boundaries.
 */
export class ThinkTagParser {
    private state: 'detecting' | 'inside_think' | 'outside_think' = 'detecting';
    private buffer: string = '';

    feed(text: string): ThinkTagParserResult {
        if (!text) return {};

        if (this.state === 'outside_think') {
            return { content: text };
        }

        this.buffer += text;

        if (this.state === 'detecting') {
            let checkIdx = 0;
            while (checkIdx < this.buffer.length && /\s/.test(this.buffer[checkIdx]!)) {
                checkIdx++;
            }
            const nonWs = this.buffer.slice(checkIdx);
            const thinkTag = '<think>';

            if (nonWs.length === 0) {
                return {};
            }

            if (thinkTag.startsWith(nonWs)) {
                if (nonWs === thinkTag) {
                    this.state = 'inside_think';
                    this.buffer = '';
                    return {};
                }
                return {};
            } else if (nonWs.startsWith(thinkTag)) {
                this.state = 'inside_think';
                this.buffer = nonWs.slice(thinkTag.length);
                return this.processInsideThink();
            } else {
                this.state = 'outside_think';
                const flushed = this.buffer;
                this.buffer = '';
                return { content: flushed };
            }
        }

        if (this.state === 'inside_think') {
            return this.processInsideThink();
        }

        return {};
    }

    private processInsideThink(): ThinkTagParserResult {
        const closeTag = '</think>';
        const closeIdx = this.buffer.indexOf(closeTag);

        if (closeIdx !== -1) {
            const thinkingText = this.buffer.slice(0, closeIdx);
            const contentText = this.buffer.slice(closeIdx + closeTag.length);
            this.state = 'outside_think';
            this.buffer = '';

            const result: ThinkTagParserResult = {};
            if (thinkingText) result.thinking = thinkingText;
            if (contentText) result.content = contentText;
            return result;
        }

        let partialLength = 0;
        for (let i = 1; i < closeTag.length && i <= this.buffer.length; i++) {
            if (this.buffer.endsWith(closeTag.slice(0, i))) {
                partialLength = i;
            }
        }

        if (partialLength > 0) {
            const thinkingText = this.buffer.slice(0, this.buffer.length - partialLength);
            this.buffer = this.buffer.slice(this.buffer.length - partialLength);
            return thinkingText ? { thinking: thinkingText } : {};
        }

        const thinkingText = this.buffer;
        this.buffer = '';
        return thinkingText ? { thinking: thinkingText } : {};
    }

    flush(): ThinkTagParserResult {
        if (!this.buffer) return {};

        if (this.state === 'inside_think') {
            const text = this.buffer;
            this.buffer = '';
            return { thinking: text };
        }

        const text = this.buffer;
        this.buffer = '';
        return { content: text };
    }
}
