import { defineTool } from "./define.js";
import type {
    AskUserAnswer,
    AskUserOption,
    AskUserQuestion,
    AskUserRequest,
    AskUserResponse,
    ToolResult,
    ToolSpec,
} from "./types.js";

export const MAX_ASK_USER_QUESTIONS = 4;
export const MIN_ASK_USER_OPTIONS = 2;
export const MAX_ASK_USER_OPTIONS = 6;
export const MAX_HEADER_LENGTH = 24;

function isPlainObject(value: unknown): value is Record<string, any> {
    return value !== null && typeof value === "object" && !Array.isArray(value);
}

function normalizeOptions(
    rawOptions: unknown,
    questionIndex: number
): { ok: true; options: AskUserOption[] | undefined } | { ok: false; error: string } {
    if (rawOptions === undefined || rawOptions === null) {
        return { ok: true, options: undefined };
    }

    let parsed = rawOptions;
    if (typeof parsed === "string") {
        try {
            parsed = JSON.parse(parsed);
        } catch {
            return {
                ok: false,
                error: `Question ${questionIndex + 1} 'options' could not be parsed as JSON.`,
            };
        }
    }

    if (!Array.isArray(parsed)) {
        return {
            ok: false,
            error: `Question ${questionIndex + 1} 'options' must be an array of option objects.`,
        };
    }

    if (parsed.length === 0) {
        return { ok: true, options: undefined };
    }

    if (parsed.length < MIN_ASK_USER_OPTIONS || parsed.length > MAX_ASK_USER_OPTIONS) {
        return {
            ok: false,
            error: `Question ${questionIndex + 1} has ${parsed.length} option(s). Provide ${MIN_ASK_USER_OPTIONS}–${MAX_ASK_USER_OPTIONS} options or omit 'options' for a free-text question.`,
        };
    }

    const normalized: AskUserOption[] = [];
    const seenLabels = new Set<string>();

    for (let j = 0; j < parsed.length; j++) {
        const entry = parsed[j];
        let rawLabel: unknown;
        let rawDescription: unknown;

        if (typeof entry === "string") {
            rawLabel = entry;
        } else if (isPlainObject(entry)) {
            rawLabel = entry.label;
            rawDescription = entry.description;
        } else {
            return {
                ok: false,
                error: `Question ${questionIndex + 1} option ${j + 1} must be an object with a 'label' string.`,
            };
        }

        if (typeof rawLabel !== "string" || !rawLabel.trim()) {
            return {
                ok: false,
                error: `Question ${questionIndex + 1} option ${j + 1} must have a non-empty 'label' string.`,
            };
        }

        const label = rawLabel.trim();
        const labelKey = label.toLowerCase();
        if (seenLabels.has(labelKey)) {
            return {
                ok: false,
                error: `Question ${questionIndex + 1} has duplicate option label '${label}'.`,
            };
        }
        seenLabels.add(labelKey);

        const description =
            typeof rawDescription === "string" && rawDescription.trim()
                ? rawDescription.trim()
                : undefined;

        normalized.push({
            label,
            ...(description !== undefined ? { description } : {}),
        });
    }

    return { ok: true, options: normalized };
}

export function normalizeAskUserArgs(
    raw: Record<string, any>
): { ok: true; request: AskUserRequest } | { ok: false; error: string } {
    let rawQuestions: unknown = raw?.questions;
    if (typeof rawQuestions === "string") {
        try {
            rawQuestions = JSON.parse(rawQuestions);
        } catch {
            return { ok: false, error: "Failed to parse 'questions' argument as JSON." };
        }
    }

    if (isPlainObject(rawQuestions) && "question" in rawQuestions) {
        rawQuestions = [rawQuestions];
    }

    if (!Array.isArray(rawQuestions) || rawQuestions.length === 0) {
        return {
            ok: false,
            error: "'questions' must be a non-empty array of 1–4 question objects.",
        };
    }

    if (rawQuestions.length > MAX_ASK_USER_QUESTIONS) {
        return {
            ok: false,
            error: `Too many questions (${rawQuestions.length}). Ask at most ${MAX_ASK_USER_QUESTIONS} questions per ask_user call.`,
        };
    }

    const usedIds = new Set<string>();
    const questions: AskUserQuestion[] = [];

    for (let i = 0; i < rawQuestions.length; i++) {
        const item = rawQuestions[i];
        if (!isPlainObject(item)) {
            return {
                ok: false,
                error: `Question ${i + 1} must be an object with a 'question' string.`,
            };
        }

        if (typeof item.question !== "string" || !item.question.trim()) {
            return {
                ok: false,
                error: `Question ${i + 1} must have a non-empty 'question' string.`,
            };
        }

        const questionText = item.question.trim();

        const baseId =
            typeof item.id === "string" && item.id.trim() ? item.id.trim() : `q${i + 1}`;
        let id = baseId;
        let suffix = 2;
        while (usedIds.has(id)) {
            id = `${baseId}_${suffix++}`;
        }
        usedIds.add(id);

        const rawHeader =
            typeof item.header === "string" && item.header.trim()
                ? item.header.trim()
                : `Q${i + 1}`;
        const header =
            rawHeader.length > MAX_HEADER_LENGTH
                ? rawHeader.slice(0, MAX_HEADER_LENGTH).trimEnd()
                : rawHeader;

        const optionsResult = normalizeOptions(item.options, i);
        if (!optionsResult.ok) {
            return optionsResult;
        }

        const options = optionsResult.options;
        const multiSelect = Boolean(item.multiSelect) && Boolean(options && options.length > 0);
        const placeholder =
            typeof item.placeholder === "string" && item.placeholder.trim()
                ? item.placeholder.trim()
                : undefined;

        questions.push({
            id,
            header,
            question: questionText,
            ...(options !== undefined ? { options } : {}),
            ...(multiSelect ? { multiSelect: true } : {}),
            ...(placeholder !== undefined ? { placeholder } : {}),
        });
    }

    return { ok: true, request: { questions } };
}

function formatAnswerText(answer: AskUserAnswer | undefined): string {
    if (!answer) return "(no answer)";
    const selected = answer.selected.map(s => s.trim()).filter(Boolean);
    const customText = answer.customText?.trim();

    if (selected.length > 0 && customText) {
        return `${selected.join(", ")} (Other: ${customText})`;
    }
    if (selected.length > 0) {
        return selected.join(", ");
    }
    if (customText) {
        return customText;
    }
    return "(no answer)";
}

export function formatAskUserResult(
    request: AskUserRequest,
    response: AskUserResponse
): ToolResult {
    if (response.status === "cancelled") {
        return {
            content:
                "User dismissed the question prompt without answering. Do not immediately re-ask; either proceed with reasonable defaults (stating assumptions) or ask briefly in plain text and end your turn.",
            status: "denied",
            metadata: {
                askUser: {
                    questions: request.questions,
                    answers: [],
                    cancelled: true,
                },
            },
        };
    }

    const answerById = new Map<string, AskUserAnswer>();
    for (const ans of response.answers) {
        answerById.set(ans.questionId, ans);
    }

    const normalizedAnswers: AskUserAnswer[] = request.questions.map((q) => {
        const raw = answerById.get(q.id);
        const selected = (raw?.selected ?? []).map(s => s.trim()).filter(Boolean);
        const customText = raw?.customText?.trim();
        return {
            questionId: q.id,
            selected,
            ...(customText ? { customText } : {}),
        };
    });

    if (request.questions.length === 1) {
        const q = request.questions[0]!;
        const answerText = formatAnswerText(normalizedAnswers[0]);
        return {
            content: `Answered [${q.header}]: ${answerText}\n\nQuestion: ${q.question}\nAnswer: ${answerText}`,
            status: "success",
            metadata: {
                askUser: {
                    questions: request.questions,
                    answers: normalizedAnswers,
                    cancelled: false,
                },
            },
        };
    }

    const summaryPairs = request.questions.map((q, idx) => {
        const answerText = formatAnswerText(normalizedAnswers[idx]);
        return `${q.header}: ${answerText}`;
    });
    const detailLines = request.questions.map((q, idx) => {
        const answerText = formatAnswerText(normalizedAnswers[idx]);
        return `${idx + 1}. [${q.header}] ${q.question}\n   Answer: ${answerText}`;
    });

    return {
        content: `Answered ${request.questions.length} questions (${summaryPairs.join("; ")})\n\n${detailLines.join("\n")}`,
        status: "success",
        metadata: {
            askUser: {
                questions: request.questions,
                answers: normalizedAnswers,
                cancelled: false,
            },
        },
    };
}

export const askUserTool: ToolSpec = defineTool({
    name: "ask_user",
    description:
        "Ask the user 1–4 concise clarifying questions with optional predefined choices or free-text input. " +
        "Use only when a missing user decision materially changes the solution and cannot be determined from the workspace. " +
        "Batch related questions into a single call, and put the recommended option first when offering choices (an 'Other' free-text option is added automatically; omit 'options' for a pure free-text question). " +
        "Do NOT use ask_user for passwords, API keys, or secrets (responses are saved in session history), permission checks handled by tool guards, or destructive/external confirmations (ask for those in plain text and end your turn). " +
        "Do not bundle mutating tool calls in the same turn as ask_user.",
    parameters: {
        type: "object",
        properties: {
            questions: {
                type: "array",
                description: "1–4 clarifying questions. Batch related decisions into a single call.",
                items: {
                    type: "object",
                    properties: {
                        id: {
                            type: "string",
                            description: "Optional short key (defaults to q1, q2, ...).",
                        },
                        header: {
                            type: "string",
                            description: "Short label for tabs/summary (1–3 words, e.g., 'Auth', 'Storage').",
                        },
                        question: {
                            type: "string",
                            description: "Clear, specific question to ask the user.",
                        },
                        options: {
                            type: "array",
                            description:
                                "Optional predefined choices (2–6 items). Omit for a free-text question. An 'Other' free-text option is added automatically.",
                            items: {
                                type: "object",
                                properties: {
                                    label: {
                                        type: "string",
                                        description: "Concise choice label. Put recommended option first.",
                                    },
                                    description: {
                                        type: "string",
                                        description: "Optional brief explanation of trade-offs.",
                                    },
                                },
                                required: ["label"],
                            },
                        },
                        multiSelect: {
                            type: "boolean",
                            description: "Allow selecting multiple options. Defaults to false.",
                        },
                        placeholder: {
                            type: "string",
                            description: "Optional placeholder text for free-text input.",
                        },
                    },
                    required: ["question"],
                },
            },
        },
        required: ["questions"],
    },
    tags: ["agent", "interactive"],
    handler: async (args, ctx): Promise<ToolResult> => {
        if (ctx?.agentId && ctx.agentId !== "main") {
            return {
                content:
                    "Error: Subagents cannot call ask_user. Report ambiguities or missing decisions back to the parent agent in your final response.",
                status: "denied",
            };
        }

        const parsed = normalizeAskUserArgs(args);
        if (!parsed.ok) {
            return {
                content: `Error: ${parsed.error}`,
                status: "error",
            };
        }

        const requestUserInput = ctx?.requestUserInput ?? ctx?.runtimeOverrides?.requestUserInput;
        if (!requestUserInput) {
            return {
                content:
                    "ask_user is unavailable in non-interactive mode. Proceed using reasonable assumptions and state them clearly, or explain what information is needed in your final response.",
                status: "error",
            };
        }

        if (ctx?.signal?.aborted) {
            return {
                content: "Question cancelled because execution was aborted.",
                status: "denied",
                metadata: {
                    askUser: {
                        questions: parsed.request.questions,
                        answers: [],
                        cancelled: true,
                    },
                },
            };
        }

        const response = await requestUserInput(parsed.request, ctx?.signal);

        if (ctx?.signal?.aborted) {
            return {
                content: "Question cancelled because execution was aborted.",
                status: "denied",
                metadata: {
                    askUser: {
                        questions: parsed.request.questions,
                        answers: [],
                        cancelled: true,
                    },
                },
            };
        }

        return formatAskUserResult(parsed.request, response);
    },
});
