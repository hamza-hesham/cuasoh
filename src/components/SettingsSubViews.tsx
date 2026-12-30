import React, { useMemo, useState } from 'react';
import { Box, Text, useInput } from 'ink';
import TextInput from './TextInput.js';
import type { ShellApprovalRule } from '../tools/guards/shell-classifier/types.js';
import { addAllowedDir, clearAllowedDirs, removeAllowedDir } from '../tools/guards/path-safety.js';
import { clearShellApprovalRules, removeShellApprovalRule } from '../tools/guards/shell-classifier.js';
import { formatHomePath } from '../helpers/settings.js';
import { COLORS } from '../constants/theme.js';
import {
    clipText,
    computeViewLayout,
    computeVisibleRowWindow,
    formatScrollPosition,
    ViewFrame,
    type FooterHint,
} from './ui/ViewFrame.js';
import { handleListNavKey, useListCursor } from '../hooks/useListCursor.js';

export interface VisibleWindow {
    start: number;
    end: number;
}

/**
 * Computes a centered [start, end) slice for scrollable lists inside fixed-height terminals.
 */
export function computeVisibleWindow(total: number, selectedIndex: number, maxVisible: number): VisibleWindow {
    if (total <= 0) return { start: 0, end: 0 };
    const size = Math.max(1, Math.min(total, maxVisible));
    let start = selectedIndex - Math.floor(size / 2);
    if (start < 0) start = 0;
    if (start + size > total) start = Math.max(0, total - size);
    return { start, end: start + size };
}

export interface PrioritizedFooterHint extends FooterHint {
    /** Higher numbers are trimmed first when footer width is tight (0 = keep). */
    priority?: number | undefined;
}

/**
 * Trims lower-priority middle footer hints first so primary actions and the trailing
 * Esc hint remain visible on narrow terminals (e.g. 60 columns).
 */
export function fitPriorityFooterHints(
    hints: readonly PrioritizedFooterHint[],
    maxWidth: number,
): FooterHint[] {
    const items = hints.map((hint, idx) => ({ hint, idx, priority: hint.priority ?? 1 }));
    const measure = (list: typeof items) =>
        list.reduce(
            (sum, entry, i) => sum + (i > 0 ? 3 : 0) + entry.hint.key.length + 1 + entry.hint.label.length,
            0,
        );

    while (items.length > 1 && measure(items) > maxWidth) {
        let dropPos = -1;
        let highestPriority = 0;
        for (let i = items.length - 1; i >= 0; i--) {
            const p = items[i]!.priority;
            if (p > highestPriority) {
                highestPriority = p;
                dropPos = i;
            }
        }
        if (dropPos === -1) break;
        items.splice(dropPos, 1);
    }

    return items.map(({ hint: { key, label, bold } }) => ({
        key,
        label,
        ...(bold !== undefined ? { bold } : {}),
    }));
}

interface AllowedDirsViewProps {
    dirs: string[];
    terminalHeight: number;
    terminalWidth?: number | undefined;
    onBack: () => void;
}

export function AllowedDirsView({
    dirs,
    terminalHeight,
    terminalWidth = 80,
    onBack,
}: AllowedDirsViewProps) {
    const [adding, setAdding] = useState(false);
    const [newDir, setNewDir] = useState('');
    const [statusMessage, setStatusMessage] = useState<string | null>(null);

    const dirItems = useMemo(() => {
        const counts = new Map<string, number>();
        return dirs.map((dir, index) => {
            const count = counts.get(dir) ?? 0;
            counts.set(dir, count + 1);
            return { dir, index, key: `${dir}#${count}` };
        });
    }, [dirs]);

    const cursor = useListCursor({
        items: dirItems,
        getKey: (item) => item.key,
    });

    const extraChromeRows = !adding && statusMessage ? 2 : 0;
    const layout = computeViewLayout({
        terminalWidth,
        terminalHeight,
        hasFooter: true,
        extraChromeRows,
    });

    const { startRow, endRow } = computeVisibleRowWindow(dirItems, cursor.index, layout.bodyMaxRows);
    const visibleDirs = dirItems.slice(startRow, endRow);
    const footerRight = !adding
        ? formatScrollPosition(cursor.index, dirItems.length, startRow > 0, endRow < dirItems.length)
        : '';

    useInput((input, key) => {
        if (adding) {
            if (key.escape) {
                setAdding(false);
                setNewDir('');
            }
            return;
        }
        if (key.escape) {
            onBack();
            return;
        }
        if (input === 'a') {
            setAdding(true);
            setStatusMessage(null);
            return;
        }
        if (handleListNavKey(input, key, cursor, Math.max(1, layout.bodyMaxRows - 2))) {
            return;
        }
        if ((input === 'd' || key.backspace || key.delete || key.return) && dirItems.length > 0) {
            const result = removeAllowedDir(String(cursor.index + 1));
            if (result.removed) {
                setStatusMessage(`Removed ${formatHomePath(result.path ?? '')}`);
                cursor.anchorTo(null, Math.max(0, Math.min(cursor.index, dirItems.length - 2)));
            }
            return;
        }
        if (input === 'c' && dirItems.length > 0) {
            clearAllowedDirs();
            cursor.reset();
            setStatusMessage('Cleared all custom allowed directories.');
        }
    });

    const footerBudget = Math.max(10, layout.innerWidth - (footerRight ? footerRight.length + 2 : 0));
    const footerHints = adding
        ? [
            { key: 'Enter', label: 'confirm' },
            { key: 'Esc', label: 'cancel' },
        ]
        : fitPriorityFooterHints(
            [
                ...(dirItems.length > 0 ? [{ key: '↑↓', label: 'move', priority: 0 }] : []),
                { key: 'a', label: 'add', priority: 0 },
                ...(dirItems.length > 0
                    ? [
                        { key: 'd/Enter', label: 'remove', priority: 0 },
                        { key: 'c', label: 'clear', priority: 1 },
                    ]
                    : []),
                { key: 'Esc', label: 'back', priority: 0 },
            ],
            footerBudget,
        );

    const hairline = '─'.repeat(layout.innerWidth);

    return (
        <ViewFrame
            title="Allowed Directories (Session)"
            headerRight={
                <Text color={COLORS.muted}>
                    {dirs.length} custom {dirs.length === 1 ? 'directory' : 'directories'}
                </Text>
            }
            footerHints={footerHints}
            footerRight={footerRight || undefined}
            terminalWidth={terminalWidth}
            terminalHeight={terminalHeight}
            extraChromeRows={extraChromeRows}
        >
            {adding ? (
                <Box flexDirection="column">
                    <Text bold wrap="truncate-end">
                        {clipText('Add directory path:', layout.innerWidth)}
                    </Text>
                    <Box flexDirection="row" width="100%" flexShrink={0}>
                        <Text color={COLORS.focus} bold>{'› '}</Text>
                        <TextInput
                            value={newDir}
                            onChange={setNewDir}
                            onSubmit={(val) => {
                                const trimmed = val.trim();
                                if (trimmed) {
                                    const added = addAllowedDir(trimmed);
                                    setStatusMessage(`Added ${formatHomePath(added)}`);
                                }
                                setAdding(false);
                                setNewDir('');
                            }}
                            placeholder="/path/to/directory"
                        />
                    </Box>
                </Box>
            ) : dirItems.length === 0 ? (
                <Box flexDirection="column">
                    <Text color={COLORS.muted} wrap="truncate-end">
                        {clipText('No custom allowed directories configured for this session.', layout.innerWidth)}
                    </Text>
                    <Text color={COLORS.muted} wrap="truncate-end">
                        {clipText('Project root and session directory are always allowed.', layout.innerWidth)}
                    </Text>
                </Box>
            ) : (
                visibleDirs.map((entry) => {
                    const isSelected = entry.index === cursor.index;
                    const label = clipText(`${entry.index + 1}. ${formatHomePath(entry.dir)}`, Math.max(4, layout.innerWidth - 2));
                    return (
                        <Box key={entry.key} flexDirection="row" width="100%" flexShrink={0}>
                            <Text color={isSelected ? COLORS.focus : COLORS.muted} bold={isSelected}>
                                {isSelected ? '› ' : '  '}
                            </Text>
                            <Text {...(isSelected ? { color: COLORS.focus } : {})} bold={isSelected} wrap="truncate-end">
                                {label}
                            </Text>
                        </Box>
                    );
                })
            )}

            {!adding && statusMessage ? (
                <>
                    <Text color={COLORS.border} dimColor wrap="truncate-end">{hairline}</Text>
                    <Text color={COLORS.muted} wrap="truncate-end">
                        {clipText(statusMessage, layout.innerWidth)}
                    </Text>
                </>
            ) : null}
        </ViewFrame>
    );
}

export function formatShellRuleSummary(rule: ShellApprovalRule): string {
    if (rule.label) return rule.label;
    if (rule.kind === 'exact') {
        const args = rule.match.argv.join(' ');
        return args ? `${rule.match.executable} ${args}` : rule.match.executable;
    }
    return `${rule.operation} (${rule.kind})`;
}

const SHELL_RULE_TRAY_SCOPE_LINES = 3;

interface ShellRulesViewProps {
    rules: ShellApprovalRule[];
    terminalHeight: number;
    terminalWidth?: number | undefined;
    onBack: () => void;
}

export function ShellRulesView({
    rules,
    terminalHeight,
    terminalWidth = 80,
    onBack,
}: ShellRulesViewProps) {
    const [statusMessage, setStatusMessage] = useState<string | null>(null);

    const ruleItems = useMemo(() => {
        const counts = new Map<string, number>();
        return rules.map((rule, index) => {
            const base = `${rule.kind}:${formatShellRuleSummary(rule)}:${JSON.stringify(rule)}`;
            const count = counts.get(base) ?? 0;
            counts.set(base, count + 1);
            return { rule, index, key: `${base}#${count}` };
        });
    }, [rules]);

    const cursor = useListCursor({
        items: ruleItems,
        getKey: (item) => item.key,
    });

    const hasTray = ruleItems.length > 0;
    const extraChromeRows =
        (hasTray ? 1 + SHELL_RULE_TRAY_SCOPE_LINES : 0) +
        (statusMessage ? (hasTray ? 1 : 2) : 0);

    const layout = computeViewLayout({
        terminalWidth,
        terminalHeight,
        hasFooter: true,
        extraChromeRows,
    });

    const { startRow, endRow } = computeVisibleRowWindow(ruleItems, cursor.index, layout.bodyMaxRows);
    const visibleRules = ruleItems.slice(startRow, endRow);
    const selectedRule = cursor.item?.rule;
    const footerRight = formatScrollPosition(cursor.index, ruleItems.length, startRow > 0, endRow < ruleItems.length);

    useInput((input, key) => {
        if (key.escape) {
            onBack();
            return;
        }
        if (handleListNavKey(input, key, cursor, Math.max(1, layout.bodyMaxRows - 2))) {
            return;
        }
        if ((input === 'd' || key.backspace || key.delete || key.return) && ruleItems.length > 0) {
            const summary = formatShellRuleSummary(ruleItems[cursor.index]!.rule);
            if (removeShellApprovalRule(cursor.index)) {
                setStatusMessage(`Revoked rule: ${summary}`);
                cursor.anchorTo(null, Math.max(0, Math.min(cursor.index, ruleItems.length - 2)));
            }
            return;
        }
        if (input === 'c' && ruleItems.length > 0) {
            clearShellApprovalRules();
            cursor.reset();
            setStatusMessage('Cleared all session shell approval rules.');
        }
    });

    const footerBudget = Math.max(10, layout.innerWidth - (footerRight ? footerRight.length + 2 : 0));
    const footerHints = fitPriorityFooterHints(
        [
            ...(ruleItems.length > 0
                ? [
                    { key: '↑↓', label: 'move', priority: 0 },
                    { key: 'd/Enter', label: 'revoke', priority: 0 },
                    { key: 'c', label: 'clear', priority: 1 },
                ]
                : []),
            { key: 'Esc', label: 'back', priority: 0 },
        ],
        footerBudget,
    );

    const hairline = '─'.repeat(layout.innerWidth);
    const rawScopeLines = selectedRule?.scopeDescription ?? [];
    const trayLines = Array.from({ length: SHELL_RULE_TRAY_SCOPE_LINES }, (_, idx) => {
        if (idx === 0 && rawScopeLines.length === 0) {
            return clipText('No scope details.', layout.innerWidth);
        }
        const line = rawScopeLines[idx];
        return line ? clipText(`• ${line}`, layout.innerWidth) : ' ';
    });

    return (
        <ViewFrame
            title="Shell Approval Rules (Session)"
            headerRight={
                <Text color={COLORS.muted}>
                    {rules.length} {rules.length === 1 ? 'rule' : 'rules'}
                </Text>
            }
            footerHints={footerHints}
            footerRight={footerRight || undefined}
            terminalWidth={terminalWidth}
            terminalHeight={terminalHeight}
            extraChromeRows={extraChromeRows}
        >
            {ruleItems.length === 0 ? (
                <Text color={COLORS.muted} wrap="truncate-end">
                    {clipText('No session shell approval rules saved.', layout.innerWidth)}
                </Text>
            ) : (
                visibleRules.map((entry) => {
                    const isSelected = entry.index === cursor.index;
                    const label = clipText(
                        `${entry.index + 1}. [${entry.rule.kind}] ${formatShellRuleSummary(entry.rule)}`,
                        Math.max(4, layout.innerWidth - 2),
                    );
                    return (
                        <Box key={entry.key} flexDirection="row" width="100%" flexShrink={0}>
                            <Text color={isSelected ? COLORS.focus : COLORS.muted} bold={isSelected}>
                                {isSelected ? '› ' : '  '}
                            </Text>
                            <Text {...(isSelected ? { color: COLORS.focus } : {})} bold={isSelected} wrap="truncate-end">
                                {label}
                            </Text>
                        </Box>
                    );
                })
            )}

            {hasTray ? (
                <>
                    <Text color={COLORS.border} dimColor wrap="truncate-end">{hairline}</Text>
                    {trayLines.map((line, i) => (
                        <Text key={i} color={COLORS.muted} wrap="truncate-end">{line}</Text>
                    ))}
                </>
            ) : null}

            {statusMessage ? (
                <>
                    {!hasTray ? <Text color={COLORS.border} dimColor wrap="truncate-end">{hairline}</Text> : null}
                    <Text color={COLORS.muted} wrap="truncate-end">
                        {clipText(statusMessage, layout.innerWidth)}
                    </Text>
                </>
            ) : null}
        </ViewFrame>
    );
}
