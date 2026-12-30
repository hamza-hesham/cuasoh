/**
 * Normalizes provider-specific finish/stop reason strings into a consistent
 * cross-provider vocabulary:
 * - "stop" / "STOP" -> "end_turn"
 * - "length" / "LENGTH" / "max_tokens" / "MAX_TOKENS" / "max_output_tokens" -> "max_tokens"
 * All other non-empty reasons pass through trimmed and unchanged.
 */
export function normalizeStopReason(reason: string): string {
    const trimmed = reason.trim();
    const lower = trimmed.toLowerCase();
    if (lower === "stop") {
        return "end_turn";
    }
    if (lower === "length" || lower === "max_tokens" || lower === "max_output_tokens") {
        return "max_tokens";
    }
    return trimmed;
}

/**
 * Returns true when a stop reason indicates the model stopped due to hitting
 * its output token limit (handling both normalized and raw provider values).
 */
export function isLengthStopReason(reason?: string | null): boolean {
    if (!reason) return false;
    const lower = reason.trim().toLowerCase();
    return lower === "length" || lower === "max_tokens" || lower === "max_output_tokens";
}
