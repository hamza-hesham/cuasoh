/*
 Hard Coded values for fallback if the provider doesn't provide the context length
*/

export const CONTEXT_LENGTH = {
    // Anthropic
    "claude-opus-4-6": 1_000_000,
    "claude-sonnet-4-6": 1_000_000,
    "claude-haiku-4-5": 200_000,

    // OpenAI
    "gpt-4.1": 1_000_000,
    "gpt-4.1-mini": 1_000_000,
    "gpt-4o": 128_000,
    "gpt-4o-mini": 128_000,
    "gpt-5.4": 272_000,

    // Google
    "gemini-2.5-pro": 128_000,
    "gemini-2.5-flash": 1_000_000,
    "gemini-3-pro": 1_000_000,
    "gemini-3-flash": 1_000_000,
    "gemini-3.1-pro": 1_000_000,
    "gemini-3.5-flash": 1_000_000,

    // Mistral
    "mistral-large-2": 128_000,
    "devstral": 128_000,

    // DeepSeek
    "deepseek-r1": 128_000,
    "deepseek-v3": 128_000,

    // Qwen
    "qwen3.5": 256_000,
    "qwen3.6": 1_000_000,
    "qwen3.7": 1_000_000,

    // Zhipu
    "glm-4.5": 128_000,
    "glm-4.5-air": 128_000,
    "glm-4.6": 128_000,
    "glm-5": 200_000,
    "glm-5.1": 1_000_000,

    // MiniMax
    "minimax-m2.5": 198_000,
    "minimax-m2.7": 200_000,
    "minimax-m3": 512_000,
}