import { useEffect, useRef, useState } from "react";
import { Box, Text, useInput } from "ink";
import { ScrollView, type ScrollViewRef } from "ink-scroll-view";
import type { ToolPreview } from "../tools/utils/getToolPreview.js";
import { renderToolPreviewBody } from "./ui/ToolPreviewRenderer.js";
import type {
    ShellApprovalChoice,
    ShellApprovalRule,
} from "../tools/guards/shell-classifier/types.js";
import { COLORS } from "../constants/theme.js";

type ConfirmationChoice = "approve" | "reject" | "allow_dir" | "allow_always";

const actionLabels: Record<string, string> = {
    run_shell: "Run shell command",
    run_command: "Run shell command",
    write_file: "Write file",
    edit_file: "Edit file",
    delete_file: "Delete file",
    read_file: "Read file",
    create_directory: "Create directory",
    list_directory: "List directory",
    grep: "Search files",
};

export function ConfirmationModal({
    toolName,
    preview,
    reason,
    targetDir,
    approvalChoice,
    onApprove,
    onApproveAndAllowDir,
    onApproveSessionRule,
    onReject,
    isExpanded,
    onToggleExpand,
    terminalHeight,
    terminalWidth = 80,
}: {
    toolName: string;
    preview: ToolPreview;
    reason?: string | undefined;
    targetDir?: string | undefined;
    approvalChoice?: ShellApprovalChoice | undefined;
    onApprove: () => void;
    onApproveAndAllowDir?: ((dir: string) => void) | undefined;
    onApproveSessionRule?: ((rules: ShellApprovalRule[]) => void) | undefined;
    onReject: () => void;
    isExpanded: boolean;
    onToggleExpand: () => void;
    terminalHeight: number;
    terminalWidth?: number | undefined;
}) {
    const canAllowDir = Boolean(targetDir && onApproveAndAllowDir);
    const canAllowAlways = Boolean(
        approvalChoice &&
        onApproveSessionRule &&
        !canAllowDir
    );
    const destructive = preview.destructive || toolName === "delete_file";
    const [selected, setSelected] = useState<ConfirmationChoice>(destructive ? "reject" : "approve");
    const scrollRef = useRef<ScrollViewRef>(null);

    useEffect(() => {
        setSelected(destructive ? "reject" : "approve");
        scrollRef.current?.scrollToTop();
    }, [preview, toolName, targetDir, approvalChoice, destructive]);

    const choices: ConfirmationChoice[] = canAllowDir
        ? ["approve", "reject", "allow_dir"]
        : canAllowAlways
        ? ["approve", "allow_always", "reject"]
        : ["approve", "reject"];

    const alwaysLabel = canAllowAlways && approvalChoice ? approvalChoice.label : "Always allow";

    const choiceDetails = canAllowAlways && approvalChoice ? approvalChoice.details : [];

    useInput((input, key) => {
        const next = key.rightArrow || (key.tab && !key.shift);
        const previous = key.leftArrow || (key.tab && key.shift);
        if (next || previous) {
            setSelected(value => {
                const index = choices.indexOf(value);
                return choices[(index + (next ? 1 : choices.length - 1)) % choices.length]!;
            });
            return;
        }
        if (key.upArrow || input === "w" || input === "k") scrollRef.current?.scrollBy(-1);
        if (key.downArrow || input === "s" || input === "j") scrollRef.current?.scrollBy(1);
        if (key.pageUp) scrollRef.current?.scrollBy(-5);
        if (key.pageDown) scrollRef.current?.scrollBy(5);
        if ((key.ctrl && input === "o") || input === "\u000f") {
            onToggleExpand();
            return;
        }
        if (input === "y" || input === "Y") {
            onApprove();
            return;
        }
        if (input === "n" || input === "N" || key.escape) {
            onReject();
            return;
        }
        if (key.return) {
            if (selected === "approve") onApprove();
            else if (selected === "reject") onReject();
            else if (selected === "allow_always" && canAllowAlways && approvalChoice && onApproveSessionRule) {
                onApproveSessionRule(approvalChoice.rules);
            } else if (selected === "allow_dir" && canAllowDir && targetDir && onApproveAndAllowDir) {
                onApproveAndAllowDir(targetDir);
            }
        }
    });

    const safeHeight = terminalHeight > 0 ? terminalHeight : 24;
    const safeWidth = terminalWidth > 0 ? terminalWidth : 80;
    const contentWidth = Math.max(1, safeWidth - 3);
    const actionButtonLabels = [
        "Allow once",
        ...(canAllowAlways ? [alwaysLabel] : []),
        "Deny",
        ...(canAllowDir ? ["Allow directory"] : []),
    ];
    const totalActionsWidth =
        actionButtonLabels.reduce((sum, label) => sum + label.length + 6, 0) +
        Math.max(0, actionButtonLabels.length - 1) * 2;
    const stackedActions = contentWidth < totalActionsWidth;
    const action = preview.action || actionLabels[toolName] || toolName.replace(/_/g, " ");
    const title = preview.title.trim().split("\n")[0] || "";
    const legacyTarget = title.match(/^(?:Editing file|Writing to file|Reading file|Deleting file|Creating directory|Listing directory|Searching with grep in):\s*(.+)$/i)?.[1];
    const target = preview.target || legacyTarget;
    const targetLabel = toolName === "run_shell" || toolName === "run_command" ? "Working directory: " : "";
    const directoryScope = targetDir ? `Directory to allow: ${targetDir}` : undefined;
    const approvalReason = targetDir && (!reason || /^(Write refused outside allowed directories|Access outside allowed directories)/.test(reason))
        ? "Outside allowed directories"
        : reason;
    const warning = preview.warning || (destructive ? "Permanent deletion. This cannot be undone." : undefined);
    const help = "← → select · Enter confirm · Esc deny · ↑ ↓ scroll · Ctrl+O " + (isExpanded ? "collapse" : "expand");
    const wrappedLines = (text?: string) => text ? text.split("\n").reduce((sum, line) => sum + Math.max(1, Math.ceil(line.length / contentWidth)), 0) : 0;
    const actionRows = stackedActions
        ? actionButtonLabels.reduce((sum, label) => sum + wrappedLines(`› [ ${label} ]`), 0)
        : 1;
    const choiceDetailRows = choiceDetails.reduce((sum, line) => sum + wrappedLines(`  ${line}`), 0);
    const chromeLines = 2 + wrappedLines("Approval required") + wrappedLines(action)
        + wrappedLines(target ? targetLabel + target : undefined) + wrappedLines(preview.summary)
        + wrappedLines(approvalReason ? "Approval needed: " + approvalReason : undefined)
        + wrappedLines(directoryScope) + wrappedLines(warning) + choiceDetailRows + 1 + actionRows + wrappedLines(help);
    const availableHeight = Math.max(1, safeHeight - chromeLines - 2);
    const previewHeight = isExpanded ? availableHeight : Math.min(12, Math.max(1, Math.floor(availableHeight * 0.5)));
    const showPreview = preview.hasContent !== false;

    const button = (label: string, focused: boolean, id: string) => (
        <Text key={id} bold={focused} {...(focused ? { color: COLORS.focus } : {})}>
            {focused ? "›" : " "} [ {label} ]
        </Text>
    );

    return (
        <Box flexDirection="column" width="100%" flexShrink={0}>
            <Box borderStyle="single" borderLeft={false} borderRight={false}
                borderColor={destructive ? COLORS.danger : COLORS.border} flexDirection="column" paddingX={1} width="100%">
                <Text dimColor>Approval required</Text>
                <Text bold>{action}</Text>
                {target && <Text dimColor wrap="wrap">{targetLabel}{target}</Text>}
                {preview.summary && <Text dimColor wrap="wrap">{preview.summary}</Text>}
                {approvalReason && <Text color={COLORS.focus} wrap="wrap">Approval needed: {approvalReason}</Text>}
                {directoryScope && <Text color={COLORS.focus} wrap="wrap">{directoryScope}</Text>}
                {warning && <Text color={destructive ? COLORS.danger : COLORS.focus} wrap="wrap">{warning}</Text>}
                {showPreview && (
                    <Box marginTop={1} flexDirection="column" width="100%">
                        <ScrollView ref={scrollRef} height={previewHeight}>
                            {renderToolPreviewBody(preview, { isExpanded })}
                        </ScrollView>
                    </Box>
                )}
                {choiceDetails.length > 0 && (
                    <Box marginTop={1} flexDirection="column">
                        {choiceDetails.map((detail, idx) => (
                            <Text key={idx} dimColor wrap="wrap">{"  "}{detail}</Text>
                        ))}
                    </Box>
                )}
                <Box marginTop={1} flexDirection={stackedActions ? "column" : "row"} columnGap={2}>
                    {button("Allow once", selected === "approve", "approve")}
                    {canAllowAlways && button(alwaysLabel, selected === "allow_always", "allow_always")}
                    {button("Deny", selected === "reject", "reject")}
                    {canAllowDir && button("Allow directory", selected === "allow_dir", "allow_dir")}
                </Box>
                <Text dimColor wrap="wrap">{help}</Text>
            </Box>
        </Box>
    );
}
