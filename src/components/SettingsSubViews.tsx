import React, { useState } from 'react';
import { Box, Text, useInput } from 'ink';
import TextInput from './TextInput.js';
import type { ShellApprovalRule } from '../tools/guards/shell-classifier/types.js';
import { addAllowedDir, clearAllowedDirs, removeAllowedDir } from '../tools/guards/path-safety.js';
import { clearShellApprovalRules, removeShellApprovalRule } from '../tools/guards/shell-classifier.js';
import { formatHomePath } from '../helpers/settings.js';
import { BRAND } from '../constants/theme.js';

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

interface AllowedDirsViewProps {
    dirs: string[];
    terminalHeight: number;
    onBack: () => void;
}

export function AllowedDirsView({ dirs, terminalHeight, onBack }: AllowedDirsViewProps) {
    const [selectedIndex, setSelectedIndex] = useState(0);
    const [adding, setAdding] = useState(false);
    const [newDir, setNewDir] = useState('');
    const [statusMessage, setStatusMessage] = useState<string | null>(null);

    const clampedIndex = Math.min(selectedIndex, Math.max(0, dirs.length - 1));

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
        if (key.upArrow && dirs.length > 0) {
            setSelectedIndex(Math.max(0, clampedIndex - 1));
            return;
        }
        if (key.downArrow && dirs.length > 0) {
            setSelectedIndex(Math.min(dirs.length - 1, clampedIndex + 1));
            return;
        }
        if ((input === 'd' || key.backspace || key.delete || key.return) && dirs.length > 0) {
            const result = removeAllowedDir(String(clampedIndex + 1));
            if (result.removed) {
                setStatusMessage(`Removed ${formatHomePath(result.path ?? '')}`);
                setSelectedIndex(Math.max(0, Math.min(clampedIndex, dirs.length - 2)));
            }
            return;
        }
        if (input === 'c' && dirs.length > 0) {
            clearAllowedDirs();
            setSelectedIndex(0);
            setStatusMessage('Cleared all custom allowed directories.');
        }
    });

    const maxVisible = Math.max(3, terminalHeight - 10);
    const { start, end } = computeVisibleWindow(dirs.length, clampedIndex, maxVisible);
    const visibleDirs = dirs.slice(start, end);

    return (
        <Box flexDirection="column" borderStyle="single" borderLeft={false} borderRight={false} borderColor={BRAND.amber} paddingX={1}>
            <Box flexDirection="row" justifyContent="space-between" marginBottom={1}>
                <Text bold color={BRAND.gold}>Allowed Directories (Session)</Text>
                <Text color="gray">{dirs.length} custom {dirs.length === 1 ? 'directory' : 'directories'}</Text>
            </Box>

            {adding ? (
                <Box flexDirection="column" marginBottom={1}>
                    <Text color={BRAND.gold}>Add directory path (Enter to confirm, Esc to cancel):</Text>
                    <Box flexDirection="row" marginTop={1}>
                        <Text color={BRAND.gold} bold>{'› '}</Text>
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
            ) : dirs.length === 0 ? (
                <Box flexDirection="column" marginBottom={1}>
                    <Text color="gray">No custom allowed directories configured for this session.</Text>
                    <Text color="gray">Project root and session directory are always allowed.</Text>
                </Box>
            ) : (
                <Box flexDirection="column" marginBottom={1}>
                    {start > 0 && <Text color="gray">  ↑ {start} more</Text>}
                    {visibleDirs.map((dir, i) => {
                        const idx = start + i;
                        const isSelected = idx === clampedIndex;
                        return (
                            <Text key={`${idx}-${dir}`} {...(isSelected ? { color: BRAND.gold } : {})} bold={isSelected} wrap="truncate-end">
                                {isSelected ? '› ' : '  '}{idx + 1}. {formatHomePath(dir)}
                            </Text>
                        );
                    })}
                    {end < dirs.length && <Text color="gray">  ↓ {dirs.length - end} more</Text>}
                </Box>
            )}

            {statusMessage && (
                <Box marginBottom={1}>
                    <Text color={BRAND.butter}>{statusMessage}</Text>
                </Box>
            )}

            <Text color="gray" wrap="truncate-end">
                ↑↓ select · <Text bold color={BRAND.baked}>a</Text> add · <Text bold color={BRAND.gold}>d/Enter</Text> remove · <Text bold color={BRAND.butter}>c</Text> clear all · <Text bold color={BRAND.danger}>Esc</Text> back
            </Text>
        </Box>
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

interface ShellRulesViewProps {
    rules: ShellApprovalRule[];
    terminalHeight: number;
    onBack: () => void;
}

export function ShellRulesView({ rules, terminalHeight, onBack }: ShellRulesViewProps) {
    const [selectedIndex, setSelectedIndex] = useState(0);
    const [statusMessage, setStatusMessage] = useState<string | null>(null);

    const clampedIndex = Math.min(selectedIndex, Math.max(0, rules.length - 1));

    useInput((input, key) => {
        if (key.escape) {
            onBack();
            return;
        }
        if (key.upArrow && rules.length > 0) {
            setSelectedIndex(Math.max(0, clampedIndex - 1));
            return;
        }
        if (key.downArrow && rules.length > 0) {
            setSelectedIndex(Math.min(rules.length - 1, clampedIndex + 1));
            return;
        }
        if ((input === 'd' || key.backspace || key.delete || key.return) && rules.length > 0) {
            const summary = formatShellRuleSummary(rules[clampedIndex]!);
            if (removeShellApprovalRule(clampedIndex)) {
                setStatusMessage(`Revoked rule: ${summary}`);
                setSelectedIndex(Math.max(0, Math.min(clampedIndex, rules.length - 2)));
            }
            return;
        }
        if (input === 'c' && rules.length > 0) {
            clearShellApprovalRules();
            setSelectedIndex(0);
            setStatusMessage('Cleared all session shell approval rules.');
        }
    });

    const maxVisible = Math.max(2, terminalHeight - 12);
    const { start, end } = computeVisibleWindow(rules.length, clampedIndex, maxVisible);
    const visibleRules = rules.slice(start, end);
    const selectedRule = rules[clampedIndex];

    return (
        <Box flexDirection="column" borderStyle="single" borderLeft={false} borderRight={false} borderColor={BRAND.amber} paddingX={1}>
            <Box flexDirection="row" justifyContent="space-between" marginBottom={1}>
                <Text bold color={BRAND.gold}>Shell Approval Rules (Session)</Text>
                <Text color="gray">{rules.length} {rules.length === 1 ? 'rule' : 'rules'}</Text>
            </Box>

            {rules.length === 0 ? (
                <Box marginBottom={1}>
                    <Text color="gray">No session shell approval rules saved.</Text>
                </Box>
            ) : (
                <Box flexDirection="column" marginBottom={1}>
                    {start > 0 && <Text color="gray">  ↑ {start} more</Text>}
                    {visibleRules.map((rule, i) => {
                        const idx = start + i;
                        const isSelected = idx === clampedIndex;
                        return (
                            <Text key={`${idx}-${rule.kind}-${formatShellRuleSummary(rule)}`} {...(isSelected ? { color: BRAND.gold } : {})} bold={isSelected} wrap="truncate-end">
                                {isSelected ? '› ' : '  '}{idx + 1}. [{rule.kind}] {formatShellRuleSummary(rule)}
                            </Text>
                        );
                    })}
                    {end < rules.length && <Text color="gray">  ↓ {rules.length - end} more</Text>}

                    {selectedRule?.scopeDescription && selectedRule.scopeDescription.length > 0 && (
                        <Box flexDirection="column" paddingLeft={2} paddingTop={1}>
                            {selectedRule.scopeDescription.map((line, i) => (
                                <Text key={i} color="gray" wrap="wrap">• {line}</Text>
                            ))}
                        </Box>
                    )}
                </Box>
            )}

            {statusMessage && (
                <Box marginBottom={1}>
                    <Text color={BRAND.butter}>{statusMessage}</Text>
                </Box>
            )}

            <Text color="gray" wrap="truncate-end">
                ↑↓ select · <Text bold color={BRAND.gold}>d/Enter</Text> revoke · <Text bold color={BRAND.butter}>c</Text> clear all · <Text bold color={BRAND.danger}>Esc</Text> back
            </Text>
        </Box>
    );
}
