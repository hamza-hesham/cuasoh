const SAFE_PSEUDO_DEVICES = new Set([
    "/dev/null",
    "/dev/stdout",
    "/dev/stderr",
    "/dev/stdin",
    "/dev/zero",
    "/dev/urandom",
    "/dev/random",
]);

/** Exempt descriptor references, never a directory prefix or a traversable suffix. */
export function isSafePseudoDevicePath(value: string): boolean {
    if (SAFE_PSEUDO_DEVICES.has(value)) return true;
    // Compare the entire match too: JavaScript's $ anchor also matches before a final newline.
    return /^\/(?:dev\/fd|proc\/self\/fd)\/[0-9]+$/.exec(value)?.[0] === value;
}
