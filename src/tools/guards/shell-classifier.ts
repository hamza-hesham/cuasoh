export {
    type RiskCategory,
    type ClassificationVerdict,
    type StaticClassificationResult,
    type ShellClassificationContext,
    type StaticCheckContext,
    type ExtractedSessionHistory,
    type LLMClassifierDeps,
    type ClassifyShellCommandOptions,
    type ParsedSimpleCommand,
    type ParsedShellAnalysis,
    type SemanticApprovalRule,
    type ExactApprovalRule,
    type ShellApprovalRule,
    type ShellApprovalChoice,
    formatRiskyCommandDenial,
} from "./shell-classifier/types.js";

export { parseShellCommand, stripShellComments } from "./shell-classifier/ast.js";

export {
    computeFileFingerprint,
    resolveExecutablePath,
    bindShellApprovalRule,
    evaluateApprovalRules,
    proposeApprovalChoiceForCommand,
    BUILT_IN_GIT_STATUS_RULE,
} from "./shell-classifier/approval-rules.js";

export {
    checkHardBlocks,
    findOutsidePaths,
    isStaticallySafeCommand,
    classifyCommandStatic,
} from "./shell-classifier/static-check.js";

export {
    extractSessionClassifierContext,
    extractReferencedScriptPreviews,
} from "./shell-classifier/context.js";

export {
    clearClassifierVerdictCache,
    classifyWithSystemOne,
    SHELL_CLASSIFIER_SYSTEM_PROMPT,
    LLM_CLASSIFIER_MAX_TOKENS,
    parseLLMClassifierResponse,
    classifyWithLLM,
    classifyShellCommand,
} from "./shell-classifier/tiers.js";

export {
    addShellApprovalRules,
    removeShellApprovalRule,
    clearShellApprovalRules,
    shellSafetyGuard,
    manageShellSafetyGuard,
} from "./shell-classifier/guards.js";
