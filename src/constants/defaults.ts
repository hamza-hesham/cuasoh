/**
 * Preserved Token Count After Compaction
 */
export const COMPACTION_BUDGET = 10_000;

/**
 * Context Usage Ratio Threshold to Trigger Compaction
 */
export const COMPACTION_THRESHOLD = 0.8;

/**
 * Maximum Length of the compaction summary
 */
export const COMPACTION_SUMMARY_LIMIT = 2000;

export const APP_VERSION = "1.0.0";
export const APP_NAME = "Cuasoh Code";

/**
 * Default maximum character budget for a single tool call output.
 * Outputs exceeding this threshold are truncated to fit within this limit during finalization.
*/
export const TOOL_OUTPUT_LIMIT = 30_000;

