export type ReasoningOption =
    | { type: "effort"; values: readonly string[] }
    | { type: "budget_tokens"; min?: number; max?: number }
    | { type: "toggle" };

export type ModelInterleavedSpec = true | { readonly field: string };

export interface ModelReasoningSpec {
    readonly reasoning: boolean;
    readonly reasoning_options?: readonly ReasoningOption[];
    readonly interleaved?: ModelInterleavedSpec;
    readonly modernTokenParam?: boolean;
    readonly contextLength?: number;
}

/**
 * Baseline reasoning specifications extracted from models.dev
 * Used when offline or before the background models.dev sync completes.
 */
export const MODEL_REASONING: Record<string, ModelReasoningSpec> = {
    "gpt-5-nano": {
        "reasoning": true,
        "reasoning_options": [
            {
                "type": "effort",
                "values": [
                    "minimal",
                    "low",
                    "medium",
                    "high"
                ]
            }
        ],
        "contextLength": 400000,
        "modernTokenParam": true
    },
    "openai/gpt-5-nano": {
        "reasoning": true,
        "reasoning_options": [
            {
                "type": "effort",
                "values": [
                    "minimal",
                    "low",
                    "medium",
                    "high"
                ]
            }
        ],
        "contextLength": 400000,
        "modernTokenParam": true
    },
    "gpt-5-pro": {
        "reasoning": true,
        "reasoning_options": [
            {
                "type": "effort",
                "values": [
                    "high"
                ]
            }
        ],
        "contextLength": 400000,
        "modernTokenParam": true
    },
    "openai/gpt-5-pro": {
        "reasoning": true,
        "reasoning_options": [
            {
                "type": "effort",
                "values": [
                    "high"
                ]
            }
        ],
        "contextLength": 400000,
        "modernTokenParam": true
    },
    "gpt-5.6-sol": {
        "reasoning": true,
        "reasoning_options": [
            {
                "type": "effort",
                "values": [
                    "none",
                    "low",
                    "medium",
                    "high",
                    "xhigh",
                    "max"
                ]
            }
        ],
        "contextLength": 1050000,
        "modernTokenParam": true
    },
    "openai/gpt-5.6-sol": {
        "reasoning": true,
        "reasoning_options": [
            {
                "type": "effort",
                "values": [
                    "none",
                    "low",
                    "medium",
                    "high",
                    "xhigh",
                    "max"
                ]
            }
        ],
        "contextLength": 1050000,
        "modernTokenParam": true
    },
    "gpt-6-astra": {
        "reasoning": true,
        "reasoning_options": [
            {
                "type": "effort",
                "values": [
                    "low",
                    "medium",
                    "high",
                    "xhigh",
                    "max"
                ]
            }
        ],
        "contextLength": 1050000,
        "modernTokenParam": true
    },
    "openai/gpt-6-astra": {
        "reasoning": true,
        "reasoning_options": [
            {
                "type": "effort",
                "values": [
                    "low",
                    "medium",
                    "high",
                    "xhigh",
                    "max"
                ]
            }
        ],
        "contextLength": 1050000,
        "modernTokenParam": true
    },
    "gpt-5.2-pro": {
        "reasoning": true,
        "reasoning_options": [
            {
                "type": "effort",
                "values": [
                    "medium",
                    "high",
                    "xhigh"
                ]
            }
        ],
        "contextLength": 400000,
        "modernTokenParam": true
    },
    "openai/gpt-5.2-pro": {
        "reasoning": true,
        "reasoning_options": [
            {
                "type": "effort",
                "values": [
                    "medium",
                    "high",
                    "xhigh"
                ]
            }
        ],
        "contextLength": 400000,
        "modernTokenParam": true
    },
    "gpt-5.3-codex-spark": {
        "reasoning": true,
        "reasoning_options": [
            {
                "type": "effort",
                "values": [
                    "none",
                    "low",
                    "medium",
                    "high",
                    "xhigh"
                ]
            }
        ],
        "contextLength": 128000,
        "modernTokenParam": true
    },
    "openai/gpt-5.3-codex-spark": {
        "reasoning": true,
        "reasoning_options": [
            {
                "type": "effort",
                "values": [
                    "none",
                    "low",
                    "medium",
                    "high",
                    "xhigh"
                ]
            }
        ],
        "contextLength": 128000,
        "modernTokenParam": true
    },
    "gpt-5.4": {
        "reasoning": true,
        "reasoning_options": [
            {
                "type": "effort",
                "values": [
                    "none",
                    "low",
                    "medium",
                    "high",
                    "xhigh"
                ]
            }
        ],
        "contextLength": 1050000,
        "modernTokenParam": true
    },
    "openai/gpt-5.4": {
        "reasoning": true,
        "reasoning_options": [
            {
                "type": "effort",
                "values": [
                    "none",
                    "low",
                    "medium",
                    "high",
                    "xhigh"
                ]
            }
        ],
        "contextLength": 1050000,
        "modernTokenParam": true
    },
    "gpt-5.1": {
        "reasoning": true,
        "reasoning_options": [
            {
                "type": "effort",
                "values": [
                    "none",
                    "low",
                    "medium",
                    "high"
                ]
            }
        ],
        "contextLength": 400000,
        "modernTokenParam": true
    },
    "openai/gpt-5.1": {
        "reasoning": true,
        "reasoning_options": [
            {
                "type": "effort",
                "values": [
                    "none",
                    "low",
                    "medium",
                    "high"
                ]
            }
        ],
        "contextLength": 400000,
        "modernTokenParam": true
    },
    "o1": {
        "reasoning": true,
        "reasoning_options": [
            {
                "type": "effort",
                "values": [
                    "low",
                    "medium",
                    "high"
                ]
            }
        ],
        "contextLength": 200000,
        "modernTokenParam": true
    },
    "openai/o1": {
        "reasoning": true,
        "reasoning_options": [
            {
                "type": "effort",
                "values": [
                    "low",
                    "medium",
                    "high"
                ]
            }
        ],
        "contextLength": 200000,
        "modernTokenParam": true
    },
    "gpt-5.6-luna": {
        "reasoning": true,
        "reasoning_options": [
            {
                "type": "effort",
                "values": [
                    "none",
                    "low",
                    "medium",
                    "high",
                    "xhigh",
                    "max"
                ]
            }
        ],
        "contextLength": 1050000,
        "modernTokenParam": true
    },
    "openai/gpt-5.6-luna": {
        "reasoning": true,
        "reasoning_options": [
            {
                "type": "effort",
                "values": [
                    "none",
                    "low",
                    "medium",
                    "high",
                    "xhigh",
                    "max"
                ]
            }
        ],
        "contextLength": 1050000,
        "modernTokenParam": true
    },
    "gpt-5.3-codex": {
        "reasoning": true,
        "reasoning_options": [
            {
                "type": "effort",
                "values": [
                    "none",
                    "low",
                    "medium",
                    "high",
                    "xhigh"
                ]
            }
        ],
        "contextLength": 400000,
        "modernTokenParam": true
    },
    "openai/gpt-5.3-codex": {
        "reasoning": true,
        "reasoning_options": [
            {
                "type": "effort",
                "values": [
                    "none",
                    "low",
                    "medium",
                    "high",
                    "xhigh"
                ]
            }
        ],
        "contextLength": 400000,
        "modernTokenParam": true
    },
    "o1-pro": {
        "reasoning": true,
        "reasoning_options": [
            {
                "type": "effort",
                "values": [
                    "low",
                    "medium",
                    "high"
                ]
            }
        ],
        "contextLength": 200000,
        "modernTokenParam": true
    },
    "openai/o1-pro": {
        "reasoning": true,
        "reasoning_options": [
            {
                "type": "effort",
                "values": [
                    "low",
                    "medium",
                    "high"
                ]
            }
        ],
        "contextLength": 200000,
        "modernTokenParam": true
    },
    "gpt-5.4-nano": {
        "reasoning": true,
        "reasoning_options": [
            {
                "type": "effort",
                "values": [
                    "none",
                    "low",
                    "medium",
                    "high",
                    "xhigh"
                ]
            }
        ],
        "contextLength": 400000,
        "modernTokenParam": true
    },
    "openai/gpt-5.4-nano": {
        "reasoning": true,
        "reasoning_options": [
            {
                "type": "effort",
                "values": [
                    "none",
                    "low",
                    "medium",
                    "high",
                    "xhigh"
                ]
            }
        ],
        "contextLength": 400000,
        "modernTokenParam": true
    },
    "gpt-5.5-pro": {
        "reasoning": true,
        "reasoning_options": [
            {
                "type": "effort",
                "values": [
                    "medium",
                    "high",
                    "xhigh"
                ]
            }
        ],
        "contextLength": 1050000,
        "modernTokenParam": true
    },
    "openai/gpt-5.5-pro": {
        "reasoning": true,
        "reasoning_options": [
            {
                "type": "effort",
                "values": [
                    "medium",
                    "high",
                    "xhigh"
                ]
            }
        ],
        "contextLength": 1050000,
        "modernTokenParam": true
    },
    "gpt-5.4-mini": {
        "reasoning": true,
        "reasoning_options": [
            {
                "type": "effort",
                "values": [
                    "none",
                    "low",
                    "medium",
                    "high",
                    "xhigh"
                ]
            }
        ],
        "contextLength": 400000,
        "modernTokenParam": true
    },
    "openai/gpt-5.4-mini": {
        "reasoning": true,
        "reasoning_options": [
            {
                "type": "effort",
                "values": [
                    "none",
                    "low",
                    "medium",
                    "high",
                    "xhigh"
                ]
            }
        ],
        "contextLength": 400000,
        "modernTokenParam": true
    },
    "gpt-5.6": {
        "reasoning": true,
        "reasoning_options": [
            {
                "type": "effort",
                "values": [
                    "none",
                    "low",
                    "medium",
                    "high",
                    "xhigh",
                    "max"
                ]
            }
        ],
        "contextLength": 1050000,
        "modernTokenParam": true
    },
    "openai/gpt-5.6": {
        "reasoning": true,
        "reasoning_options": [
            {
                "type": "effort",
                "values": [
                    "none",
                    "low",
                    "medium",
                    "high",
                    "xhigh",
                    "max"
                ]
            }
        ],
        "contextLength": 1050000,
        "modernTokenParam": true
    },
    "gpt-5-mini": {
        "reasoning": true,
        "reasoning_options": [
            {
                "type": "effort",
                "values": [
                    "minimal",
                    "low",
                    "medium",
                    "high"
                ]
            }
        ],
        "contextLength": 400000,
        "modernTokenParam": true
    },
    "openai/gpt-5-mini": {
        "reasoning": true,
        "reasoning_options": [
            {
                "type": "effort",
                "values": [
                    "minimal",
                    "low",
                    "medium",
                    "high"
                ]
            }
        ],
        "contextLength": 400000,
        "modernTokenParam": true
    },
    "gpt-5.4-pro": {
        "reasoning": true,
        "reasoning_options": [
            {
                "type": "effort",
                "values": [
                    "medium",
                    "high",
                    "xhigh"
                ]
            }
        ],
        "contextLength": 1050000,
        "modernTokenParam": true
    },
    "openai/gpt-5.4-pro": {
        "reasoning": true,
        "reasoning_options": [
            {
                "type": "effort",
                "values": [
                    "medium",
                    "high",
                    "xhigh"
                ]
            }
        ],
        "contextLength": 1050000,
        "modernTokenParam": true
    },
    "gpt-5.6-terra": {
        "reasoning": true,
        "reasoning_options": [
            {
                "type": "effort",
                "values": [
                    "none",
                    "low",
                    "medium",
                    "high",
                    "xhigh",
                    "max"
                ]
            }
        ],
        "contextLength": 1050000,
        "modernTokenParam": true
    },
    "openai/gpt-5.6-terra": {
        "reasoning": true,
        "reasoning_options": [
            {
                "type": "effort",
                "values": [
                    "none",
                    "low",
                    "medium",
                    "high",
                    "xhigh",
                    "max"
                ]
            }
        ],
        "contextLength": 1050000,
        "modernTokenParam": true
    },
    "gpt-5.2": {
        "reasoning": true,
        "reasoning_options": [
            {
                "type": "effort",
                "values": [
                    "none",
                    "low",
                    "medium",
                    "high",
                    "xhigh"
                ]
            }
        ],
        "contextLength": 400000,
        "modernTokenParam": true
    },
    "openai/gpt-5.2": {
        "reasoning": true,
        "reasoning_options": [
            {
                "type": "effort",
                "values": [
                    "none",
                    "low",
                    "medium",
                    "high",
                    "xhigh"
                ]
            }
        ],
        "contextLength": 400000,
        "modernTokenParam": true
    },
    "gpt-5": {
        "reasoning": true,
        "reasoning_options": [
            {
                "type": "effort",
                "values": [
                    "minimal",
                    "low",
                    "medium",
                    "high"
                ]
            }
        ],
        "contextLength": 400000,
        "modernTokenParam": true
    },
    "openai/gpt-5": {
        "reasoning": true,
        "reasoning_options": [
            {
                "type": "effort",
                "values": [
                    "minimal",
                    "low",
                    "medium",
                    "high"
                ]
            }
        ],
        "contextLength": 400000,
        "modernTokenParam": true
    },
    "gpt-5.2-chat-latest": {
        "reasoning": true,
        "reasoning_options": [
            {
                "type": "effort",
                "values": [
                    "medium"
                ]
            }
        ],
        "contextLength": 128000,
        "modernTokenParam": true
    },
    "openai/gpt-5.2-chat-latest": {
        "reasoning": true,
        "reasoning_options": [
            {
                "type": "effort",
                "values": [
                    "medium"
                ]
            }
        ],
        "contextLength": 128000,
        "modernTokenParam": true
    },
    "o4-mini": {
        "reasoning": true,
        "reasoning_options": [
            {
                "type": "effort",
                "values": [
                    "low",
                    "medium",
                    "high"
                ]
            }
        ],
        "contextLength": 200000,
        "modernTokenParam": true
    },
    "openai/o4-mini": {
        "reasoning": true,
        "reasoning_options": [
            {
                "type": "effort",
                "values": [
                    "low",
                    "medium",
                    "high"
                ]
            }
        ],
        "contextLength": 200000,
        "modernTokenParam": true
    },
    "gpt-realtime-2.1": {
        "reasoning": true,
        "reasoning_options": [
            {
                "type": "effort",
                "values": [
                    "minimal",
                    "low",
                    "medium",
                    "high",
                    "xhigh"
                ]
            }
        ],
        "contextLength": 128000,
        "modernTokenParam": true
    },
    "openai/gpt-realtime-2.1": {
        "reasoning": true,
        "reasoning_options": [
            {
                "type": "effort",
                "values": [
                    "minimal",
                    "low",
                    "medium",
                    "high",
                    "xhigh"
                ]
            }
        ],
        "contextLength": 128000,
        "modernTokenParam": true
    },
    "o3-mini": {
        "reasoning": true,
        "reasoning_options": [
            {
                "type": "effort",
                "values": [
                    "low",
                    "medium",
                    "high"
                ]
            }
        ],
        "contextLength": 200000,
        "modernTokenParam": true
    },
    "openai/o3-mini": {
        "reasoning": true,
        "reasoning_options": [
            {
                "type": "effort",
                "values": [
                    "low",
                    "medium",
                    "high"
                ]
            }
        ],
        "contextLength": 200000,
        "modernTokenParam": true
    },
    "o3": {
        "reasoning": true,
        "reasoning_options": [
            {
                "type": "effort",
                "values": [
                    "low",
                    "medium",
                    "high"
                ]
            }
        ],
        "contextLength": 200000,
        "modernTokenParam": true
    },
    "openai/o3": {
        "reasoning": true,
        "reasoning_options": [
            {
                "type": "effort",
                "values": [
                    "low",
                    "medium",
                    "high"
                ]
            }
        ],
        "contextLength": 200000,
        "modernTokenParam": true
    },
    "o3-pro": {
        "reasoning": true,
        "reasoning_options": [
            {
                "type": "effort",
                "values": [
                    "low",
                    "medium",
                    "high"
                ]
            }
        ],
        "contextLength": 200000,
        "modernTokenParam": true
    },
    "openai/o3-pro": {
        "reasoning": true,
        "reasoning_options": [
            {
                "type": "effort",
                "values": [
                    "low",
                    "medium",
                    "high"
                ]
            }
        ],
        "contextLength": 200000,
        "modernTokenParam": true
    },
    "gpt-5.5": {
        "reasoning": true,
        "reasoning_options": [
            {
                "type": "effort",
                "values": [
                    "none",
                    "low",
                    "medium",
                    "high",
                    "xhigh"
                ]
            }
        ],
        "contextLength": 1050000,
        "modernTokenParam": true
    },
    "openai/gpt-5.5": {
        "reasoning": true,
        "reasoning_options": [
            {
                "type": "effort",
                "values": [
                    "none",
                    "low",
                    "medium",
                    "high",
                    "xhigh"
                ]
            }
        ],
        "contextLength": 1050000,
        "modernTokenParam": true
    },
    "claude-sonnet-4-6": {
        "reasoning": true,
        "reasoning_options": [
            {
                "type": "effort",
                "values": [
                    "low",
                    "medium",
                    "high",
                    "max"
                ]
            },
            {
                "type": "budget_tokens",
                "min": 1024
            }
        ],
        "contextLength": 1000000
    },
    "anthropic/claude-sonnet-4-6": {
        "reasoning": true,
        "reasoning_options": [
            {
                "type": "effort",
                "values": [
                    "low",
                    "medium",
                    "high",
                    "max"
                ]
            },
            {
                "type": "budget_tokens",
                "min": 1024
            }
        ],
        "contextLength": 1000000
    },
    "claude-opus-5": {
        "reasoning": true,
        "reasoning_options": [
            {
                "type": "effort",
                "values": [
                    "low",
                    "medium",
                    "high",
                    "xhigh",
                    "max"
                ]
            }
        ],
        "contextLength": 1000000
    },
    "anthropic/claude-opus-5": {
        "reasoning": true,
        "reasoning_options": [
            {
                "type": "effort",
                "values": [
                    "low",
                    "medium",
                    "high",
                    "xhigh",
                    "max"
                ]
            }
        ],
        "contextLength": 1000000
    },
    "claude-opus-4-5": {
        "reasoning": true,
        "reasoning_options": [
            {
                "type": "effort",
                "values": [
                    "low",
                    "medium",
                    "high"
                ]
            },
            {
                "type": "budget_tokens",
                "min": 1024
            }
        ],
        "contextLength": 200000
    },
    "anthropic/claude-opus-4-5": {
        "reasoning": true,
        "reasoning_options": [
            {
                "type": "effort",
                "values": [
                    "low",
                    "medium",
                    "high"
                ]
            },
            {
                "type": "budget_tokens",
                "min": 1024
            }
        ],
        "contextLength": 200000
    },
    "claude-fable-5-1": {
        "reasoning": true,
        "reasoning_options": [
            {
                "type": "effort",
                "values": [
                    "low",
                    "medium",
                    "high",
                    "xhigh",
                    "max"
                ]
            }
        ],
        "contextLength": 1000000
    },
    "anthropic/claude-fable-5-1": {
        "reasoning": true,
        "reasoning_options": [
            {
                "type": "effort",
                "values": [
                    "low",
                    "medium",
                    "high",
                    "xhigh",
                    "max"
                ]
            }
        ],
        "contextLength": 1000000
    },
    "claude-opus-4-6": {
        "reasoning": true,
        "reasoning_options": [
            {
                "type": "effort",
                "values": [
                    "low",
                    "medium",
                    "high",
                    "max"
                ]
            },
            {
                "type": "budget_tokens",
                "min": 1024
            }
        ],
        "contextLength": 1000000
    },
    "anthropic/claude-opus-4-6": {
        "reasoning": true,
        "reasoning_options": [
            {
                "type": "effort",
                "values": [
                    "low",
                    "medium",
                    "high",
                    "max"
                ]
            },
            {
                "type": "budget_tokens",
                "min": 1024
            }
        ],
        "contextLength": 1000000
    },
    "claude-sonnet-4-5-20250929": {
        "reasoning": true,
        "reasoning_options": [
            {
                "type": "budget_tokens",
                "min": 1024
            }
        ],
        "contextLength": 1000000
    },
    "anthropic/claude-sonnet-4-5-20250929": {
        "reasoning": true,
        "reasoning_options": [
            {
                "type": "budget_tokens",
                "min": 1024
            }
        ],
        "contextLength": 1000000
    },
    "claude-opus-4-7": {
        "reasoning": true,
        "reasoning_options": [
            {
                "type": "effort",
                "values": [
                    "low",
                    "medium",
                    "high",
                    "xhigh",
                    "max"
                ]
            }
        ],
        "contextLength": 1000000
    },
    "anthropic/claude-opus-4-7": {
        "reasoning": true,
        "reasoning_options": [
            {
                "type": "effort",
                "values": [
                    "low",
                    "medium",
                    "high",
                    "xhigh",
                    "max"
                ]
            }
        ],
        "contextLength": 1000000
    },
    "claude-haiku-4-5-20251001": {
        "reasoning": true,
        "reasoning_options": [
            {
                "type": "budget_tokens",
                "min": 1024
            }
        ],
        "contextLength": 200000
    },
    "anthropic/claude-haiku-4-5-20251001": {
        "reasoning": true,
        "reasoning_options": [
            {
                "type": "budget_tokens",
                "min": 1024
            }
        ],
        "contextLength": 200000
    },
    "claude-fable-5": {
        "reasoning": true,
        "reasoning_options": [
            {
                "type": "effort",
                "values": [
                    "low",
                    "medium",
                    "high",
                    "xhigh",
                    "max"
                ]
            }
        ],
        "contextLength": 1000000
    },
    "anthropic/claude-fable-5": {
        "reasoning": true,
        "reasoning_options": [
            {
                "type": "effort",
                "values": [
                    "low",
                    "medium",
                    "high",
                    "xhigh",
                    "max"
                ]
            }
        ],
        "contextLength": 1000000
    },
    "claude-haiku-4-5": {
        "reasoning": true,
        "reasoning_options": [
            {
                "type": "budget_tokens",
                "min": 1024
            }
        ],
        "contextLength": 200000
    },
    "anthropic/claude-haiku-4-5": {
        "reasoning": true,
        "reasoning_options": [
            {
                "type": "budget_tokens",
                "min": 1024
            }
        ],
        "contextLength": 200000
    },
    "claude-sonnet-4-5": {
        "reasoning": true,
        "reasoning_options": [
            {
                "type": "budget_tokens",
                "min": 1024
            }
        ],
        "contextLength": 1000000
    },
    "anthropic/claude-sonnet-4-5": {
        "reasoning": true,
        "reasoning_options": [
            {
                "type": "budget_tokens",
                "min": 1024
            }
        ],
        "contextLength": 1000000
    },
    "claude-opus-4-8": {
        "reasoning": true,
        "reasoning_options": [
            {
                "type": "effort",
                "values": [
                    "low",
                    "medium",
                    "high",
                    "xhigh",
                    "max"
                ]
            }
        ],
        "contextLength": 1000000
    },
    "anthropic/claude-opus-4-8": {
        "reasoning": true,
        "reasoning_options": [
            {
                "type": "effort",
                "values": [
                    "low",
                    "medium",
                    "high",
                    "xhigh",
                    "max"
                ]
            }
        ],
        "contextLength": 1000000
    },
    "claude-sonnet-5": {
        "reasoning": true,
        "reasoning_options": [
            {
                "type": "toggle"
            },
            {
                "type": "effort",
                "values": [
                    "low",
                    "medium",
                    "high",
                    "xhigh",
                    "max"
                ]
            }
        ],
        "contextLength": 1000000
    },
    "anthropic/claude-sonnet-5": {
        "reasoning": true,
        "reasoning_options": [
            {
                "type": "toggle"
            },
            {
                "type": "effort",
                "values": [
                    "low",
                    "medium",
                    "high",
                    "xhigh",
                    "max"
                ]
            }
        ],
        "contextLength": 1000000
    },
    "claude-opus-4-5-20251101": {
        "reasoning": true,
        "reasoning_options": [
            {
                "type": "effort",
                "values": [
                    "low",
                    "medium",
                    "high"
                ]
            },
            {
                "type": "budget_tokens",
                "min": 1024
            }
        ],
        "contextLength": 200000
    },
    "anthropic/claude-opus-4-5-20251101": {
        "reasoning": true,
        "reasoning_options": [
            {
                "type": "effort",
                "values": [
                    "low",
                    "medium",
                    "high"
                ]
            },
            {
                "type": "budget_tokens",
                "min": 1024
            }
        ],
        "contextLength": 200000
    },
    "gemma-4-26b-a4b-it": {
        "reasoning": true,
        "reasoning_options": [
            {
                "type": "toggle"
            }
        ],
        "contextLength": 262144
    },
    "google/gemma-4-26b-a4b-it": {
        "reasoning": true,
        "reasoning_options": [
            {
                "type": "toggle"
            }
        ],
        "contextLength": 262144
    },
    "gemini-3.1-pro-preview-customtools": {
        "reasoning": true,
        "reasoning_options": [
            {
                "type": "effort",
                "values": [
                    "low",
                    "medium",
                    "high"
                ]
            }
        ],
        "contextLength": 1048576
    },
    "google/gemini-3.1-pro-preview-customtools": {
        "reasoning": true,
        "reasoning_options": [
            {
                "type": "effort",
                "values": [
                    "low",
                    "medium",
                    "high"
                ]
            }
        ],
        "contextLength": 1048576
    },
    "gemini-3.1-flash-lite-image": {
        "reasoning": true,
        "reasoning_options": [
            {
                "type": "effort",
                "values": [
                    "minimal",
                    "high"
                ]
            }
        ],
        "contextLength": 65536
    },
    "google/gemini-3.1-flash-lite-image": {
        "reasoning": true,
        "reasoning_options": [
            {
                "type": "effort",
                "values": [
                    "minimal",
                    "high"
                ]
            }
        ],
        "contextLength": 65536
    },
    "gemini-2.5-flash-image": {
        "reasoning": true,
        "reasoning_options": [],
        "contextLength": 32768
    },
    "google/gemini-2.5-flash-image": {
        "reasoning": true,
        "reasoning_options": [],
        "contextLength": 32768
    },
    "deep-research-max-preview-04-2026": {
        "reasoning": true,
        "reasoning_options": [],
        "contextLength": 131072
    },
    "google/deep-research-max-preview-04-2026": {
        "reasoning": true,
        "reasoning_options": [],
        "contextLength": 131072
    },
    "gemini-3-pro-image": {
        "reasoning": true,
        "reasoning_options": [
            {
                "type": "effort",
                "values": [
                    "low",
                    "high"
                ]
            }
        ],
        "contextLength": 131072
    },
    "google/gemini-3-pro-image": {
        "reasoning": true,
        "reasoning_options": [
            {
                "type": "effort",
                "values": [
                    "low",
                    "high"
                ]
            }
        ],
        "contextLength": 131072
    },
    "gemini-3.1-pro-preview": {
        "reasoning": true,
        "reasoning_options": [
            {
                "type": "effort",
                "values": [
                    "low",
                    "medium",
                    "high"
                ]
            }
        ],
        "contextLength": 1048576
    },
    "google/gemini-3.1-pro-preview": {
        "reasoning": true,
        "reasoning_options": [
            {
                "type": "effort",
                "values": [
                    "low",
                    "medium",
                    "high"
                ]
            }
        ],
        "contextLength": 1048576
    },
    "deep-research-preview-04-2026": {
        "reasoning": true,
        "reasoning_options": [],
        "contextLength": 131072
    },
    "google/deep-research-preview-04-2026": {
        "reasoning": true,
        "reasoning_options": [],
        "contextLength": 131072
    },
    "gemini-2.5-flash-lite": {
        "reasoning": true,
        "reasoning_options": [
            {
                "type": "toggle"
            },
            {
                "type": "budget_tokens",
                "min": 512,
                "max": 24576
            }
        ],
        "contextLength": 1048576
    },
    "google/gemini-2.5-flash-lite": {
        "reasoning": true,
        "reasoning_options": [
            {
                "type": "toggle"
            },
            {
                "type": "budget_tokens",
                "min": 512,
                "max": 24576
            }
        ],
        "contextLength": 1048576
    },
    "gemini-2.5-computer-use-preview-10-2025": {
        "reasoning": true,
        "reasoning_options": [],
        "contextLength": 131072
    },
    "google/gemini-2.5-computer-use-preview-10-2025": {
        "reasoning": true,
        "reasoning_options": [],
        "contextLength": 131072
    },
    "gemini-3.6-flash": {
        "reasoning": true,
        "reasoning_options": [
            {
                "type": "effort",
                "values": [
                    "minimal",
                    "low",
                    "medium",
                    "high"
                ]
            }
        ],
        "contextLength": 1048576
    },
    "google/gemini-3.6-flash": {
        "reasoning": true,
        "reasoning_options": [
            {
                "type": "effort",
                "values": [
                    "minimal",
                    "low",
                    "medium",
                    "high"
                ]
            }
        ],
        "contextLength": 1048576
    },
    "gemini-3.1-flash-lite": {
        "reasoning": true,
        "reasoning_options": [
            {
                "type": "effort",
                "values": [
                    "minimal",
                    "low",
                    "medium",
                    "high"
                ]
            }
        ],
        "contextLength": 1048576
    },
    "google/gemini-3.1-flash-lite": {
        "reasoning": true,
        "reasoning_options": [
            {
                "type": "effort",
                "values": [
                    "minimal",
                    "low",
                    "medium",
                    "high"
                ]
            }
        ],
        "contextLength": 1048576
    },
    "gemini-3.1-flash-live-preview": {
        "reasoning": true,
        "reasoning_options": [
            {
                "type": "effort",
                "values": [
                    "minimal",
                    "low",
                    "medium",
                    "high"
                ]
            }
        ],
        "contextLength": 131072
    },
    "google/gemini-3.1-flash-live-preview": {
        "reasoning": true,
        "reasoning_options": [
            {
                "type": "effort",
                "values": [
                    "minimal",
                    "low",
                    "medium",
                    "high"
                ]
            }
        ],
        "contextLength": 131072
    },
    "gemini-3.5-flash": {
        "reasoning": true,
        "reasoning_options": [
            {
                "type": "effort",
                "values": [
                    "minimal",
                    "low",
                    "medium",
                    "high"
                ]
            }
        ],
        "contextLength": 1048576
    },
    "google/gemini-3.5-flash": {
        "reasoning": true,
        "reasoning_options": [
            {
                "type": "effort",
                "values": [
                    "minimal",
                    "low",
                    "medium",
                    "high"
                ]
            }
        ],
        "contextLength": 1048576
    },
    "gemini-3.1-flash-lite-preview": {
        "reasoning": true,
        "reasoning_options": [
            {
                "type": "effort",
                "values": [
                    "minimal",
                    "low",
                    "medium",
                    "high"
                ]
            }
        ],
        "contextLength": 1048576
    },
    "google/gemini-3.1-flash-lite-preview": {
        "reasoning": true,
        "reasoning_options": [
            {
                "type": "effort",
                "values": [
                    "minimal",
                    "low",
                    "medium",
                    "high"
                ]
            }
        ],
        "contextLength": 1048576
    },
    "gemini-3.1-flash-image": {
        "reasoning": true,
        "reasoning_options": [
            {
                "type": "effort",
                "values": [
                    "minimal",
                    "high"
                ]
            }
        ],
        "contextLength": 65536
    },
    "google/gemini-3.1-flash-image": {
        "reasoning": true,
        "reasoning_options": [
            {
                "type": "effort",
                "values": [
                    "minimal",
                    "high"
                ]
            }
        ],
        "contextLength": 65536
    },
    "gemini-3.5-flash-lite": {
        "reasoning": true,
        "reasoning_options": [
            {
                "type": "effort",
                "values": [
                    "minimal",
                    "low",
                    "medium",
                    "high"
                ]
            }
        ],
        "contextLength": 1048576
    },
    "google/gemini-3.5-flash-lite": {
        "reasoning": true,
        "reasoning_options": [
            {
                "type": "effort",
                "values": [
                    "minimal",
                    "low",
                    "medium",
                    "high"
                ]
            }
        ],
        "contextLength": 1048576
    },
    "gemini-3-pro-image-preview": {
        "reasoning": true,
        "reasoning_options": [],
        "contextLength": 131072
    },
    "google/gemini-3-pro-image-preview": {
        "reasoning": true,
        "reasoning_options": [],
        "contextLength": 131072
    },
    "gemini-3.1-flash-tts-preview": {
        "reasoning": true,
        "reasoning_options": [],
        "contextLength": 8192
    },
    "google/gemini-3.1-flash-tts-preview": {
        "reasoning": true,
        "reasoning_options": [],
        "contextLength": 8192
    },
    "gemini-flash-lite-latest": {
        "reasoning": true,
        "reasoning_options": [
            {
                "type": "effort",
                "values": [
                    "minimal",
                    "low",
                    "medium",
                    "high"
                ]
            }
        ],
        "contextLength": 1048576
    },
    "google/gemini-flash-lite-latest": {
        "reasoning": true,
        "reasoning_options": [
            {
                "type": "effort",
                "values": [
                    "minimal",
                    "low",
                    "medium",
                    "high"
                ]
            }
        ],
        "contextLength": 1048576
    },
    "gemma-4-31b-it": {
        "reasoning": true,
        "reasoning_options": [
            {
                "type": "toggle"
            }
        ],
        "contextLength": 262144
    },
    "google/gemma-4-31b-it": {
        "reasoning": true,
        "reasoning_options": [
            {
                "type": "toggle"
            }
        ],
        "contextLength": 262144
    },
    "gemini-3-flash-preview": {
        "reasoning": true,
        "reasoning_options": [
            {
                "type": "effort",
                "values": [
                    "minimal",
                    "low",
                    "medium",
                    "high"
                ]
            }
        ],
        "contextLength": 1048576
    },
    "google/gemini-3-flash-preview": {
        "reasoning": true,
        "reasoning_options": [
            {
                "type": "effort",
                "values": [
                    "minimal",
                    "low",
                    "medium",
                    "high"
                ]
            }
        ],
        "contextLength": 1048576
    },
    "gemini-3.8-flash": {
        "reasoning": true,
        "reasoning_options": [
            {
                "type": "effort",
                "values": [
                    "low",
                    "medium",
                    "high"
                ]
            }
        ],
        "contextLength": 1048576
    },
    "google/gemini-3.8-flash": {
        "reasoning": true,
        "reasoning_options": [
            {
                "type": "effort",
                "values": [
                    "low",
                    "medium",
                    "high"
                ]
            }
        ],
        "contextLength": 1048576
    },
    "gemini-3.7-flash": {
        "reasoning": true,
        "reasoning_options": [
            {
                "type": "effort",
                "values": [
                    "low",
                    "medium",
                    "high"
                ]
            }
        ],
        "contextLength": 1048576
    },
    "google/gemini-3.7-flash": {
        "reasoning": true,
        "reasoning_options": [
            {
                "type": "effort",
                "values": [
                    "low",
                    "medium",
                    "high"
                ]
            }
        ],
        "contextLength": 1048576
    },
    "gemini-2.5-pro": {
        "reasoning": true,
        "reasoning_options": [
            {
                "type": "budget_tokens",
                "min": 128,
                "max": 32768
            }
        ],
        "contextLength": 1048576
    },
    "google/gemini-2.5-pro": {
        "reasoning": true,
        "reasoning_options": [
            {
                "type": "budget_tokens",
                "min": 128,
                "max": 32768
            }
        ],
        "contextLength": 1048576
    },
    "gemini-flash-latest": {
        "reasoning": true,
        "reasoning_options": [
            {
                "type": "effort",
                "values": [
                    "low",
                    "medium",
                    "high"
                ]
            }
        ],
        "contextLength": 1048576
    },
    "google/gemini-flash-latest": {
        "reasoning": true,
        "reasoning_options": [
            {
                "type": "effort",
                "values": [
                    "low",
                    "medium",
                    "high"
                ]
            }
        ],
        "contextLength": 1048576
    },
    "gemini-3.1-flash-image-preview": {
        "reasoning": true,
        "reasoning_options": [
            {
                "type": "effort",
                "values": [
                    "minimal",
                    "high"
                ]
            }
        ],
        "contextLength": 65536
    },
    "google/gemini-3.1-flash-image-preview": {
        "reasoning": true,
        "reasoning_options": [
            {
                "type": "effort",
                "values": [
                    "minimal",
                    "high"
                ]
            }
        ],
        "contextLength": 65536
    },
    "gemini-omni-flash-preview": {
        "reasoning": true,
        "reasoning_options": [],
        "contextLength": 131072
    },
    "google/gemini-omni-flash-preview": {
        "reasoning": true,
        "reasoning_options": [],
        "contextLength": 131072
    },
    "gemini-2.5-flash": {
        "reasoning": true,
        "reasoning_options": [
            {
                "type": "toggle"
            },
            {
                "type": "budget_tokens",
                "min": 0,
                "max": 24576
            }
        ],
        "contextLength": 1048576
    },
    "google/gemini-2.5-flash": {
        "reasoning": true,
        "reasoning_options": [
            {
                "type": "toggle"
            },
            {
                "type": "budget_tokens",
                "min": 0,
                "max": 24576
            }
        ],
        "contextLength": 1048576
    },
    "deepseek-v4-flash-vision-exp": {
        "reasoning": true,
        "reasoning_options": [
            {
                "type": "toggle"
            },
            {
                "type": "effort",
                "values": [
                    "low",
                    "high",
                    "max"
                ]
            }
        ],
        "interleaved": {
            "field": "reasoning_content"
        },
        "contextLength": 1000000
    },
    "deepseek/deepseek-v4-flash-vision-exp": {
        "reasoning": true,
        "reasoning_options": [
            {
                "type": "toggle"
            },
            {
                "type": "effort",
                "values": [
                    "low",
                    "high",
                    "max"
                ]
            }
        ],
        "interleaved": {
            "field": "reasoning_content"
        },
        "contextLength": 1000000
    },
    "deepseek-v4-flash": {
        "reasoning": true,
        "reasoning_options": [
            {
                "type": "toggle"
            },
            {
                "type": "effort",
                "values": [
                    "low",
                    "high",
                    "max"
                ]
            }
        ],
        "interleaved": {
            "field": "reasoning_content"
        },
        "contextLength": 1000000
    },
    "deepseek/deepseek-v4-flash": {
        "reasoning": true,
        "reasoning_options": [
            {
                "type": "toggle"
            },
            {
                "type": "effort",
                "values": [
                    "low",
                    "high",
                    "max"
                ]
            }
        ],
        "interleaved": {
            "field": "reasoning_content"
        },
        "contextLength": 1000000
    },
    "deepseek-v4-pro": {
        "reasoning": true,
        "reasoning_options": [
            {
                "type": "toggle"
            },
            {
                "type": "effort",
                "values": [
                    "high",
                    "max"
                ]
            }
        ],
        "interleaved": {
            "field": "reasoning_content"
        },
        "contextLength": 1000000
    },
    "deepseek/deepseek-v4-pro": {
        "reasoning": true,
        "reasoning_options": [
            {
                "type": "toggle"
            },
            {
                "type": "effort",
                "values": [
                    "high",
                    "max"
                ]
            }
        ],
        "interleaved": {
            "field": "reasoning_content"
        },
        "contextLength": 1000000
    },
    "deepseek-reasoner": {
        "reasoning": true,
        "reasoning_options": [],
        "interleaved": {
            "field": "reasoning_content"
        },
        "contextLength": 64000
    },
    "deepseek/deepseek-r1": {
        "reasoning": true,
        "reasoning_options": [],
        "interleaved": {
            "field": "reasoning_content"
        },
        "contextLength": 64000
    },
    "qwq-32b": {
        "reasoning": true,
        "reasoning_options": [],
        "contextLength": 131072
    },
    "qwen/qwen3-next-80b-a3b-thinking": {
        "reasoning": true,
        "reasoning_options": [],
        "contextLength": 131072
    },
    "qwen3-next-80b-a3b-thinking": {
        "reasoning": true,
        "reasoning_options": [],
        "contextLength": 131072
    }
} as const;
