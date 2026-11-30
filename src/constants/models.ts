import {
    MODEL_REASONING,
    type ModelInterleavedSpec,
    type ModelReasoningSpec,
    type ReasoningOption,
} from "./modelReasoning.js";
import { CONTEXT_LENGTH } from "./modelContextLength.js";

export { MODEL_REASONING, CONTEXT_LENGTH, type ModelInterleavedSpec, type ModelReasoningSpec, type ReasoningOption };

export type ReasoningEffortLevel =
    | 'none'
    | 'minimal'
    | 'low'
    | 'medium'
    | 'high'
    | 'xhigh'
    | 'max'
    | (string & {});

/**
 * Default connection endpoint for official OpenAI API
 */
export const DEFAULT_OPENAI_BASE_URL = "https://api.openai.com/v1";

/**
 * Default reasoning effort for reasoning-enabled models
 */
export const DEFAULT_REASONING_EFFORT: ReasoningEffortLevel = "medium";
