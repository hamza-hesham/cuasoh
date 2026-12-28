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

/** Maximum `Retry-After` duration we will sleep for before failing fast (60 seconds). */
export const MAX_RETRY_AFTER_MS = 60_000;

function readHeaderCaseInsensitive(headers: unknown, name: string): string | undefined {
    if (!headers || typeof headers !== 'object') return undefined;
    const target = name.toLowerCase();

    if (typeof (headers as { get?: unknown }).get === 'function') {
        const val = (headers as { get: (k: string) => string | null | undefined }).get(name);
        if (typeof val === 'string' && val.trim() !== '') return val.trim();
        return undefined;
    }

    for (const [key, value] of Object.entries(headers as Record<string, unknown>)) {
        if (key.toLowerCase() === target) {
            if (typeof value === 'string' && value.trim() !== '') return value.trim();
            if (typeof value === 'number' && Number.isFinite(value)) return String(value);
            if (Array.isArray(value) && typeof value[0] === 'string' && value[0].trim() !== '') {
                return value[0].trim();
            }
        }
    }
    return undefined;
}

/**
 * Extracts a server-requested retry delay in milliseconds from an API error's
 * `retry-after-ms` or `retry-after` headers (supports Fetch `Headers`, plain
 * header maps, `error.response.headers`, numeric seconds, and HTTP-date values).
 */
export function extractRetryAfterMs(error: any, nowMs: number = Date.now()): number | undefined {
    if (!error || typeof error !== 'object') return undefined;

    if (typeof error.retryAfterMs === 'number' && Number.isFinite(error.retryAfterMs) && error.retryAfterMs >= 0) {
        return Math.round(error.retryAfterMs);
    }

    const headerSources = [error.headers, error.response?.headers];

    for (const headers of headerSources) {
        const msRaw = readHeaderCaseInsensitive(headers, 'retry-after-ms');
        if (msRaw !== undefined && /^\d+(?:\.\d+)?$/.test(msRaw)) {
            const parsedMs = parseFloat(msRaw);
            if (Number.isFinite(parsedMs) && parsedMs >= 0) {
                return Math.round(parsedMs);
            }
        }

        const retryAfterRaw = readHeaderCaseInsensitive(headers, 'retry-after');
        if (retryAfterRaw !== undefined) {
            if (/^\d+(?:\.\d+)?$/.test(retryAfterRaw)) {
                const parsedSec = parseFloat(retryAfterRaw);
                if (Number.isFinite(parsedSec) && parsedSec >= 0) {
                    return Math.round(parsedSec * 1000);
                }
            }
            const parsedDate = Date.parse(retryAfterRaw);
            if (Number.isFinite(parsedDate)) {
                return Math.max(0, Math.round(parsedDate - nowMs));
            }
        }
    }

    if (typeof error.retryAfter === 'number' && Number.isFinite(error.retryAfter) && error.retryAfter >= 0) {
        return Math.round(error.retryAfter * 1000);
    }

    return undefined;
}

export function formatRetryWaitDuration(ms: number): string {
    const totalSeconds = Math.max(1, Math.round(ms / 1000));
    const hours = Math.floor(totalSeconds / 3600);
    const minutes = Math.floor((totalSeconds % 3600) / 60);
    const seconds = totalSeconds % 60;

    if (hours > 0) {
        return minutes > 0
            ? `${hours}h ${minutes}m (${totalSeconds}s)`
            : `${hours}h (${totalSeconds}s)`;
    }
    if (minutes > 0) {
        return seconds > 0
            ? `${minutes}m ${seconds}s (${totalSeconds}s)`
            : `${minutes}m (${totalSeconds}s)`;
    }
    return `${totalSeconds}s`;
}

export function formatRetryAfterExceededError(
    error: any,
    retryAfterMs: number,
    maxRetryAfterMs: number = MAX_RETRY_AFTER_MS
): string {
    const waitText = formatRetryWaitDuration(retryAfterMs);
    const capSec = Math.round(maxRetryAfterMs / 1000);
    const rawMsg = error?.message ? String(error.message) : String(error);
    return `Rate limit / quota exceeded: provider requested retry after ${waitText} (exceeds ${capSec}s retry limit). ${rawMsg}`;
}

/**
 * Pauses execution for a specified duration, aborting immediately if the signal triggers.
 */
export function abortableDelay(ms: number, signal?: AbortSignal): Promise<void> {
    return new Promise((resolve, reject) => {
        if (signal?.aborted) {
            reject(signal.reason ?? new DOMException('Aborted', 'AbortError'));
            return;
        }
        const onAbort = () => {
            clearTimeout(timer);
            reject(signal!.reason ?? new DOMException('Aborted', 'AbortError'));
        };
        const timer = setTimeout(() => {
            signal?.removeEventListener('abort', onAbort);
            resolve();
        }, ms);
        signal?.addEventListener('abort', onAbort, { once: true });
    });
}
