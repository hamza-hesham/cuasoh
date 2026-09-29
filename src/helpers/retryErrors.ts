/**
 * Error classification for provider retries.
 * Determines whether a provider error is transient (and worth retrying)
 * or permanent (and should be surfaced immediately).
 */

const RETRYABLE_NETWORK_CODES = new Set([
    'ECONNRESET',
    'ETIMEDOUT',
    'ECONNREFUSED',
    'EPIPE',
    'EAI_AGAIN',
    'ENOTFOUND',
    'UND_ERR_SOCKET',
    'UND_ERR_CONNECT_TIMEOUT',
]);

const RETRYABLE_STATUS_CODES = new Set([
    429,  // Rate limit
    500,  // Internal server error
    502,  // Bad gateway
    503,  // Service unavailable
    504,  // Gateway timeout
    529,  // Overloaded (Anthropic)
]);

const NON_RETRYABLE_STATUS_CODES = new Set([
    400,  // Bad request
    401,  // Unauthorized
    403,  // Forbidden
    404,  // Not found
    422,  // Unprocessable entity
]);

export function isRetryableError(error: any): boolean {
    if (!error) return false;

    // Never retry user aborts
    if (error.name === 'AbortError') return false;

    // Explicit retryable flag (set by our own code for detected soft failures)
    if (error.retryable === true) return true;

    // Extract HTTP status code from structured properties OR from error message.
    // Many provider SDKs embed the code in the message (e.g. "429 Provider returned error")
    const status = extractStatusCode(error);
    if (status !== undefined) {
        if (NON_RETRYABLE_STATUS_CODES.has(status)) return false;
        if (RETRYABLE_STATUS_CODES.has(status)) return true;
    }

    // Check network error codes
    const code = error.code ?? error.cause?.code;
    if (code && RETRYABLE_NETWORK_CODES.has(code)) return true;

    // Check common transient error messages
    const message = (error.message || '').toLowerCase();
    const retryablePatterns = [
        'rate limit',
        'rate_limit',
        'too many requests',
        'overloaded',
        'capacity',
        'server error',
        'internal error',
        'bad gateway',
        'service unavailable',
        'temporarily unavailable',
        'connection reset',
        'socket hang up',
        'econnreset',
        'etimedout',
        'network error',
        'fetch failed',
        'empty response',
    ];

    if (retryablePatterns.some(pattern => message.includes(pattern))) {
        return true;
    }

    return false;
}

/**
 * Try to extract an HTTP status code from an error object.
 * Checks structured properties first, then falls back to parsing the message string.
 */
function extractStatusCode(error: any): number | undefined {
    // 1. Structured properties (e.g. OpenAI/Anthropic SDK APIError)
    const structured = error.status ?? error.statusCode ?? error.response?.status;
    if (typeof structured === 'number') return structured;

    // 2. Parse from error message — require contextual keywords to avoid
    //    false positives like "timed out after 500 ms" matching as HTTP 500.
    const message = error.message || '';
    const match = message.match(/(?:status|code|http|error)\s*:?\s*([2-5]\d{2})\b/i);
    if (match) {
        return parseInt(match[1]!, 10);
    }

    return undefined;
}
