import { useEffect, useRef, useState } from "react";
import { Box, Text, useInput } from "ink";
import { ScrollView, type ScrollViewRef } from "ink-scroll-view";
import TextInput from "./TextInput.js";
import type {
    AskUserAnswer,
    AskUserQuestion,
    AskUserRequest,
    AskUserResponse,
} from "../tools/types.js";

export interface AskUserModalProps {
    request: AskUserRequest;
    onSubmit: (response: AskUserResponse) => void;
    isExpanded: boolean;
    onToggleExpand: () => void;
    terminalHeight: number;
    terminalWidth?: number | undefined;
}

interface QuestionDraft {
    selected: string[];
    useOther: boolean;
    customText: string;
    cursor: number;
}

function createEmptyDraft(): QuestionDraft {
    return {
        selected: [],
        useOther: false,
        customText: "",
        cursor: 0,
    };
}

function buildDraftsInit(questions: AskUserQuestion[]): Record<string, QuestionDraft> {
    const drafts: Record<string, QuestionDraft> = {};
    for (const q of questions) {
        drafts[q.id] = createEmptyDraft();
    }
    return drafts;
}

function isQuestionAnswered(q: AskUserQuestion, draft: QuestionDraft | undefined): boolean {
    if (!draft) return false;
    const hasOptions = Boolean(q.options && q.options.length > 0);
    if (!hasOptions) {
        return draft.customText.trim().length > 0;
    }
    return draft.selected.length > 0 || (draft.useOther && draft.customText.trim().length > 0);
}

function formatDraftSummary(q: AskUserQuestion, draft: QuestionDraft | undefined): string | null {
    if (!draft) return null;
    const hasOptions = Boolean(q.options && q.options.length > 0);
    const trimmedCustom = draft.customText.trim();
    if (!hasOptions) {
        return trimmedCustom || null;
    }
    if (draft.selected.length > 0 && draft.useOther && trimmedCustom) {
        return `${draft.selected.join(", ")} (Other: ${trimmedCustom})`;
    }
    if (draft.selected.length > 0) {
        return draft.selected.join(", ");
    }
    if (draft.useOther && trimmedCustom) {
        return `Other: ${trimmedCustom}`;
    }
    return null;
}

function buildAnswers(
    questions: AskUserQuestion[],
    drafts: Record<string, QuestionDraft>
): AskUserAnswer[] {
    return questions.map((q) => {
        const draft = drafts[q.id];
        const hasOptions = Boolean(q.options && q.options.length > 0);
        const trimmedCustom = draft?.customText.trim() ?? "";

        if (!hasOptions) {
            return {
                questionId: q.id,
                selected: [],
                ...(trimmedCustom ? { customText: trimmedCustom } : {}),
            };
        }

        const selected = draft?.selected ? [...draft.selected] : [];
        const customText = draft?.useOther && trimmedCustom ? trimmedCustom : undefined;
        return {
            questionId: q.id,
            selected,
            ...(customText ? { customText } : {}),
        };
    });
}

export function AskUserModal({
    request,
    onSubmit,
    isExpanded,
    onToggleExpand,
    terminalHeight,
    terminalWidth = 80,
}: AskUserModalProps) {
    const questions = request.questions;
    const isMultiQuestion = questions.length > 1;
    const reviewTabIndex = questions.length;
    const totalTabs = isMultiQuestion ? questions.length + 1 : 1;

    const [drafts, setDrafts] = useState<Record<string, QuestionDraft>>(() =>
        buildDraftsInit(questions)
    );
    const [activeTab, setActiveTab] = useState(0);
    const [isEditingOther, setIsEditingOther] = useState(false);
    const [reviewButton, setReviewButton] = useState<"submit" | "cancel">("submit");
    const [validationError, setValidationError] = useState<string | null>(null);
    const scrollRef = useRef<ScrollViewRef>(null);

    useEffect(() => {
        setDrafts(buildDraftsInit(request.questions));
        setActiveTab(0);
        setIsEditingOther(false);
        setReviewButton("submit");
        setValidationError(null);
        scrollRef.current?.scrollToTop();
    }, [request]);

    const isOnReviewTab = isMultiQuestion && activeTab === reviewTabIndex;
    const currentQuestion = !isOnReviewTab ? questions[activeTab] : undefined;
    const currentDraft = currentQuestion
        ? (drafts[currentQuestion.id] ?? createEmptyDraft())
        : undefined;
    const currentOptions = currentQuestion?.options;
    const hasOptions = Boolean(currentOptions && currentOptions.length > 0);
    const isFreeText = Boolean(currentQuestion && !hasOptions);
    const isMultiSelect = Boolean(currentQuestion?.multiSelect && hasOptions);
    const isEditingText = Boolean(!isOnReviewTab && currentQuestion && (isFreeText || isEditingOther));

    const updateDraft = (questionId: string, updater: (prev: QuestionDraft) => QuestionDraft) => {
        setDrafts((prev) => {
            const existing = prev[questionId] ?? createEmptyDraft();
            return {
                ...prev,
                [questionId]: updater(existing),
            };
        });
    };

    const advanceAfterAnswer = (nextDrafts: Record<string, QuestionDraft>) => {
        if (!isMultiQuestion) {
            onSubmit({
                status: "answered",
                answers: buildAnswers(questions, nextDrafts),
            });
            return;
        }

        let nextTab = reviewTabIndex;
        for (let offset = 1; offset < questions.length; offset++) {
            const candidateIdx = (activeTab + offset) % questions.length;
            const candidateQ = questions[candidateIdx]!;
            if (!isQuestionAnswered(candidateQ, nextDrafts[candidateQ.id])) {
                nextTab = candidateIdx;
                break;
            }
        }
        setActiveTab(nextTab);
        setIsEditingOther(false);
        setReviewButton("submit");
        setValidationError(null);
        scrollRef.current?.scrollToTop();
    };

    const switchTab = (delta: number) => {
        if (!isMultiQuestion) return;
        setActiveTab((prev) => (prev + delta + totalTabs) % totalTabs);
        setIsEditingOther(false);
        setValidationError(null);
        scrollRef.current?.scrollToTop();
    };

    const handleTextSubmit = (submittedValue: string) => {
        if (!currentQuestion) return;
        const trimmed = submittedValue.trim();

        if (!trimmed) {
            if (isFreeText) {
                setValidationError("Please enter an answer (or press Esc to cancel).");
                return;
            }
            if (!isMultiSelect) {
                setValidationError("Please enter a custom answer (or press Esc to go back).");
                return;
            }
            updateDraft(currentQuestion.id, (prev) => ({
                ...prev,
                useOther: false,
                customText: "",
            }));
            setIsEditingOther(false);
            setValidationError(null);
            return;
        }

        const existing = drafts[currentQuestion.id] ?? createEmptyDraft();
        if (isFreeText) {
            const nextDraft: QuestionDraft = {
                ...existing,
                customText: trimmed,
            };
            const nextDrafts = { ...drafts, [currentQuestion.id]: nextDraft };
            setDrafts(nextDrafts);
            setValidationError(null);
            advanceAfterAnswer(nextDrafts);
            return;
        }

        if (!isMultiSelect) {
            const nextDraft: QuestionDraft = {
                ...existing,
                selected: [],
                useOther: true,
                customText: trimmed,
            };
            const nextDrafts = { ...drafts, [currentQuestion.id]: nextDraft };
            setDrafts(nextDrafts);
            setIsEditingOther(false);
            setValidationError(null);
            advanceAfterAnswer(nextDrafts);
            return;
        }

        // Multi-select "Other": save note and return to checkbox navigation so user can toggle more or Enter to continue
        updateDraft(currentQuestion.id, (prev) => ({
            ...prev,
            useOther: true,
            customText: trimmed,
        }));
        setIsEditingOther(false);
        setValidationError(null);
    };

    useInput((input, key) => {
        if (key.ctrl && (input === "c" || input === "\u0003")) {
            return;
        }

        if ((key.ctrl && input === "o") || input === "\u000f") {
            onToggleExpand();
            return;
        }

        if (isEditingText) {
            if (key.escape) {
                setValidationError(null);
                if (!isFreeText) {
                    setIsEditingOther(false);
                } else {
                    onSubmit({ status: "cancelled" });
                }
                return;
            }
            if (key.tab && isMultiQuestion) {
                switchTab(key.shift ? -1 : 1);
                return;
            }
            if (key.upArrow && !isFreeText && currentQuestion && currentOptions) {
                const otherRowIndex = currentOptions.length;
                setIsEditingOther(false);
                setValidationError(null);
                updateDraft(currentQuestion.id, (prev) => ({
                    ...prev,
                    cursor: Math.max(0, otherRowIndex - 1),
                }));
                return;
            }
            return;
        }

        if (key.escape) {
            onSubmit({ status: "cancelled" });
            return;
        }

        if (key.tab && isMultiQuestion) {
            switchTab(key.shift ? -1 : 1);
            return;
        }

        if (isOnReviewTab) {
            if (key.leftArrow || key.rightArrow) {
                setReviewButton((prev) => (prev === "submit" ? "cancel" : "submit"));
                return;
            }
            if (key.upArrow || input === "k") {
                scrollRef.current?.scrollBy(-1);
                return;
            }
            if (key.downArrow || input === "j") {
                scrollRef.current?.scrollBy(1);
                return;
            }
            if (key.pageUp) {
                scrollRef.current?.scrollBy(-5);
                return;
            }
            if (key.pageDown) {
                scrollRef.current?.scrollBy(5);
                return;
            }
            if (key.return) {
                if (reviewButton === "cancel") {
                    onSubmit({ status: "cancelled" });
                    return;
                }
                const firstUnanswered = questions.findIndex(
                    (q) => !isQuestionAnswered(q, drafts[q.id])
                );
                if (firstUnanswered !== -1) {
                    setActiveTab(firstUnanswered);
                    setIsEditingOther(false);
                    setValidationError("Please answer this question before submitting.");
                    scrollRef.current?.scrollToTop();
                    return;
                }
                onSubmit({
                    status: "answered",
                    answers: buildAnswers(questions, drafts),
                });
            }
            return;
        }

        if (!currentQuestion || !currentDraft) return;

        if (isMultiQuestion && (key.leftArrow || key.rightArrow)) {
            switchTab(key.rightArrow ? 1 : -1);
            return;
        }

        if (!hasOptions || !currentOptions) return;

        const totalRows = currentOptions.length + 1;
        const otherRowIndex = currentOptions.length;
        const cursor = Math.min(currentDraft.cursor, totalRows - 1);

        if (key.upArrow || input === "k") {
            setValidationError(null);
            updateDraft(currentQuestion.id, (prev) => ({
                ...prev,
                cursor: (cursor - 1 + totalRows) % totalRows,
            }));
            return;
        }

        if (key.downArrow || input === "j") {
            setValidationError(null);
            updateDraft(currentQuestion.id, (prev) => ({
                ...prev,
                cursor: (cursor + 1) % totalRows,
            }));
            return;
        }

        if (key.pageUp) {
            scrollRef.current?.scrollBy(-5);
            return;
        }

        if (key.pageDown) {
            scrollRef.current?.scrollBy(5);
            return;
        }

        if (/^[1-9]$/.test(input)) {
            const num = Number(input);
            if (num >= 1 && num <= totalRows) {
                const targetIdx = num - 1;
                setValidationError(null);
                if (targetIdx === otherRowIndex) {
                    updateDraft(currentQuestion.id, (prev) => ({
                        ...prev,
                        cursor: targetIdx,
                        useOther: true,
                    }));
                    setIsEditingOther(true);
                } else {
                    updateDraft(currentQuestion.id, (prev) => ({
                        ...prev,
                        cursor: targetIdx,
                    }));
                }
                return;
            }
        }

        if (isMultiSelect && input === " ") {
            setValidationError(null);
            if (cursor === otherRowIndex) {
                if (currentDraft.useOther) {
                    updateDraft(currentQuestion.id, (prev) => ({
                        ...prev,
                        useOther: false,
                    }));
                    setIsEditingOther(false);
                } else {
                    updateDraft(currentQuestion.id, (prev) => ({
                        ...prev,
                        useOther: true,
                    }));
                    setIsEditingOther(true);
                }
                return;
            }

            const opt = currentOptions[cursor];
            if (!opt) return;
            updateDraft(currentQuestion.id, (prev) => {
                const exists = prev.selected.includes(opt.label);
                return {
                    ...prev,
                    selected: exists
                        ? prev.selected.filter((l) => l !== opt.label)
                        : [...prev.selected, opt.label],
                };
            });
            return;
        }

        if (key.return) {
            if (cursor === otherRowIndex) {
                if (!isMultiSelect || !currentDraft.useOther || !currentDraft.customText.trim()) {
                    setValidationError(null);
                    updateDraft(currentQuestion.id, (prev) => ({
                        ...prev,
                        useOther: true,
                    }));
                    setIsEditingOther(true);
                    return;
                }
                // In multi-select, if Other already has saved text, Enter confirms and proceeds
                setValidationError(null);
                advanceAfterAnswer(drafts);
                return;
            }

            if (!isMultiSelect) {
                const opt = currentOptions[cursor];
                if (!opt) return;
                const nextDraft: QuestionDraft = {
                    ...currentDraft,
                    selected: [opt.label],
                    useOther: false,
                };
                const nextDrafts = { ...drafts, [currentQuestion.id]: nextDraft };
                setDrafts(nextDrafts);
                setValidationError(null);
                advanceAfterAnswer(nextDrafts);
                return;
            }

            if (!isQuestionAnswered(currentQuestion, currentDraft)) {
                setValidationError("Select at least one option (Space) or choose Other.");
                return;
            }
            setValidationError(null);
            advanceAfterAnswer(drafts);
        }
    });

    const safeHeight = terminalHeight > 0 ? terminalHeight : 24;
    const safeWidth = terminalWidth > 0 ? terminalWidth : 80;
    const contentWidth = Math.max(1, safeWidth - 3);
    const wrappedLines = (text?: string) =>
        text
            ? text
                  .split("\n")
                  .reduce((sum, line) => sum + Math.max(1, Math.ceil(line.length / contentWidth)), 0)
            : 0;

    const help = isOnReviewTab
        ? "← → select · Enter confirm · Tab switch · Esc cancel · ↑ ↓ scroll · Ctrl+O " +
          (isExpanded ? "collapse" : "expand")
        : isEditingText
          ? (isFreeText
                ? "Enter submit · Shift+Enter newline · Esc cancel"
                : "Enter save · Esc back to options") +
            (isMultiQuestion ? " · Tab switch" : "") +
            " · Ctrl+O " +
            (isExpanded ? "collapse" : "expand")
          : (isMultiSelect
                ? "↑ ↓ move · Space toggle · Enter continue"
                : "↑ ↓ move · 1-9 jump · Enter select") +
            (isMultiQuestion ? " · ← → / Tab switch" : "") +
            " · Esc cancel · Ctrl+O " +
            (isExpanded ? "collapse" : "expand");

    const tabBarText = isMultiQuestion
        ? [
              ...questions.map((q, idx) => {
                  const answered = isQuestionAnswered(q, drafts[q.id]);
                  const marker = answered ? "✓" : "○";
                  const prefix = idx === activeTab ? "› " : "";
                  return `[${prefix}${idx + 1}. ${q.header} ${marker}]`;
              }),
              `[${isOnReviewTab ? "› " : ""}Submit]`,
          ].join("  ")
        : `Question · ${currentQuestion?.header ?? ""}`;

    const promptHeading = isOnReviewTab
        ? "Review your answers"
        : (currentQuestion?.question ?? "");

    const chromeLines =
        2 +
        wrappedLines(tabBarText) +
        wrappedLines(promptHeading) +
        (isMultiSelect ? 1 : 0) +
        (validationError ? wrappedLines(validationError) : 0) +
        (isOnReviewTab ? 2 : 0) +
        wrappedLines(help);

    const availableHeight = Math.max(3, safeHeight - chromeLines - 2);
    const bodyHeight = isExpanded
        ? availableHeight
        : Math.min(14, Math.max(3, Math.floor(availableHeight * 0.6)));

    return (
        <Box flexDirection="column" width="100%" flexShrink={0}>
            <Box
                borderStyle="single"
                borderLeft={false}
                borderRight={false}
                borderColor="cyan"
                flexDirection="column"
                paddingX={1}
                width="100%"
            >
                {isMultiQuestion ? (
                    <Box flexDirection="row" gap={1} flexWrap="wrap">
                        {questions.map((q, idx) => {
                            const focused = idx === activeTab;
                            const answered = isQuestionAnswered(q, drafts[q.id]);
                            return (
                                <Text
                                    key={q.id}
                                    bold={focused}
                                    color={focused ? "cyan" : answered ? "green" : "gray"}
                                >
                                    [{focused ? "› " : ""}
                                    {idx + 1}. {q.header} {answered ? "✓" : "○"}]
                                </Text>
                            );
                        })}
                        <Text bold={isOnReviewTab} color={isOnReviewTab ? "cyan" : "gray"}>
                            [{isOnReviewTab ? "› " : ""}Submit]
                        </Text>
                    </Box>
                ) : (
                    <Text dimColor>Question · {currentQuestion?.header}</Text>
                )}

                <Text bold wrap="wrap">
                    {promptHeading}
                </Text>

                {isMultiSelect && (
                    <Text dimColor>(Space to toggle, Enter to continue)</Text>
                )}

                <Box marginTop={1} flexDirection="column" width="100%">
                    <ScrollView ref={scrollRef} height={bodyHeight}>
                        {isOnReviewTab ? (
                            <Box flexDirection="column">
                                {questions.map((q, idx) => {
                                    const summary = formatDraftSummary(q, drafts[q.id]);
                                    return (
                                        <Box key={q.id} flexDirection="column" marginBottom={1}>
                                            <Text>
                                                <Text dimColor>{idx + 1}. </Text>
                                                <Text bold>{q.header}: </Text>
                                                {summary ? (
                                                    <Text color="green">{summary}</Text>
                                                ) : (
                                                    <Text color="yellow">(unanswered)</Text>
                                                )}
                                            </Text>
                                        </Box>
                                    );
                                })}
                            </Box>
                        ) : isFreeText && currentQuestion ? (
                            <Box flexDirection="row" width="100%">
                                <Text color="cyan" bold>
                                    {"> "}
                                </Text>
                                <Box flexGrow={1}>
                                    <TextInput
                                        key={currentQuestion.id}
                                        value={currentDraft?.customText ?? ""}
                                        onChange={(nextVal) => {
                                            setValidationError(null);
                                            updateDraft(currentQuestion.id, (prev) => ({
                                                ...prev,
                                                customText: nextVal,
                                            }));
                                        }}
                                        onSubmit={handleTextSubmit}
                                        tokenizePaste={true}
                                        focus={true}
                                        placeholder={
                                            currentQuestion.placeholder ?? "Type your answer..."
                                        }
                                    />
                                </Box>
                            </Box>
                        ) : currentQuestion && currentOptions && currentDraft ? (
                            <Box flexDirection="column">
                                {currentOptions.map((opt, idx) => {
                                    const focused = currentDraft.cursor === idx && !isEditingOther;
                                    const isSelected = currentDraft.selected.includes(opt.label);
                                    const marker = isMultiSelect
                                        ? isSelected
                                            ? "[x]"
                                            : "[ ]"
                                        : isSelected
                                          ? "(●)"
                                          : "( )";
                                    return (
                                        <Box key={opt.label} flexDirection="column">
                                            <Text
                                                bold={focused}
                                                color={
                                                    focused
                                                        ? "cyan"
                                                        : isSelected
                                                          ? "green"
                                                          : "white"
                                                }
                                                wrap="wrap"
                                            >
                                                {focused ? "› " : "  "}
                                                {idx + 1}. {marker} {opt.label}
                                            </Text>
                                            {opt.description && (
                                                <Text dimColor wrap="wrap">
                                                    {"      "}
                                                    {opt.description}
                                                </Text>
                                            )}
                                        </Box>
                                    );
                                })}

                                {(() => {
                                    const otherIdx = currentOptions.length;
                                    const focused = currentDraft.cursor === otherIdx;
                                    const hasCustom = Boolean(
                                        currentDraft.useOther && currentDraft.customText.trim()
                                    );
                                    const marker = isMultiSelect
                                        ? currentDraft.useOther
                                            ? "[x]"
                                            : "[ ]"
                                        : currentDraft.useOther
                                          ? "(●)"
                                          : "( )";
                                    const labelText = isMultiSelect
                                        ? hasCustom
                                            ? `Other: ${currentDraft.customText.trim()}`
                                            : "Other (custom note)"
                                        : hasCustom
                                          ? `Other: ${currentDraft.customText.trim()}`
                                          : "Type something else...";

                                    return (
                                        <Box flexDirection="column">
                                            <Text
                                                bold={focused}
                                                color={
                                                    focused
                                                        ? "cyan"
                                                        : currentDraft.useOther
                                                          ? "green"
                                                          : "white"
                                                }
                                                wrap="wrap"
                                            >
                                                {focused ? "› " : "  "}
                                                {otherIdx + 1}. {marker} {labelText}
                                            </Text>
                                            {isEditingOther && (
                                                <Box flexDirection="row" paddingLeft={4} width="100%">
                                                    <Text color="cyan" bold>
                                                        {"> "}
                                                    </Text>
                                                    <Box flexGrow={1}>
                                                        <TextInput
                                                            key={`${currentQuestion.id}-other`}
                                                            value={currentDraft.customText}
                                                            onChange={(nextVal) => {
                                                                setValidationError(null);
                                                                updateDraft(
                                                                    currentQuestion.id,
                                                                    (prev) => ({
                                                                        ...prev,
                                                                        useOther: true,
                                                                        customText: nextVal,
                                                                    })
                                                                );
                                                            }}
                                                            onSubmit={handleTextSubmit}
                                                            tokenizePaste={true}
                                                            focus={true}
                                                            placeholder={
                                                                currentQuestion.placeholder ??
                                                                "Type custom answer..."
                                                            }
                                                        />
                                                    </Box>
                                                </Box>
                                            )}
                                        </Box>
                                    );
                                })()}
                            </Box>
                        ) : null}
                    </ScrollView>
                </Box>

                {validationError && (
                    <Text color="yellow" wrap="wrap">
                        {validationError}
                    </Text>
                )}

                {isOnReviewTab && (
                    <Box marginTop={1} flexDirection="row" columnGap={2}>
                        <Text
                            bold={reviewButton === "submit"}
                            color={reviewButton === "submit" ? "cyan" : "white"}
                        >
                            {reviewButton === "submit" ? "›" : " "} [ Submit ]
                        </Text>
                        <Text
                            bold={reviewButton === "cancel"}
                            color={reviewButton === "cancel" ? "cyan" : "white"}
                        >
                            {reviewButton === "cancel" ? "›" : " "} [ Cancel ]
                        </Text>
                    </Box>
                )}

                <Text dimColor wrap="wrap">
                    {help}
                </Text>
            </Box>
        </Box>
    );
}
