import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'fs';
import os from 'os';
import path from 'path';
import React from 'react';
import { DiffViewer } from '../../../components/ui/DiffViewer.js';
import { renderToolPreviewBody } from '../../../components/ui/ToolPreviewRenderer.js';
import getToolPreview, { type ToolPreview } from '../getToolPreview.js';

const session = vi.hoisted(() => ({ rootPath: undefined as string | undefined }));
vi.mock('../../../state/sessionStore.js', () => ({
    sessionStore: { getSnapshot: () => session.rootPath ? { rootPath: session.rootPath } : null }
}));
vi.mock('../../../components/Markdown/highlight.js', () => ({
    getHighlightedCode: (content: string) => content
}));

function renderedDiff(preview: ToolPreview, isExpanded = false) {
    const element = renderToolPreviewBody(preview, { isExpanded });
    expect(React.isValidElement(element)).toBe(true);
    const diff = element as React.ReactElement<React.ComponentProps<typeof DiffViewer>>;
    expect(diff.type).toBe(DiffViewer);
    return diff.props;
}

function textContent(node: React.ReactNode): string {
    if (typeof node === 'string' || typeof node === 'number') return String(node);
    if (Array.isArray(node)) return node.map(textContent).join('');
    if (React.isValidElement<{ children?: React.ReactNode }>(node)) {
        return textContent(node.props.children);
    }
    return '';
}

describe('getToolPreview', () => {
    let root: string;
    beforeEach(() => {
        root = mkdtempSync(path.join(os.tmpdir(), 'lite-code-preview-'));
        session.rootPath = root;
    });
    afterEach(() => {
        session.rootPath = undefined;
        rmSync(root, { recursive: true, force: true });
    });

    it.each(['run_shell', 'run_command'])('resolves explicit cwd for %s against the session', tool => {
        const preview = getToolPreview(tool, { command: 'pwd', cwd: ' ./nested/../work ', background: true });
        expect(preview).toMatchObject({
            title: 'Running shell (background) [cwd:  ./nested/../work ]',
            action: 'Run shell command', target: path.join(root, 'work'),
            summary: 'Background', hasContent: true
        });
        expect(textContent(renderToolPreviewBody(preview, { isExpanded: false }))).toContain('pwd');
    });

    it.each([undefined, false])('summarizes %s background mode as Foreground', background => {
        const preview = getToolPreview('run_shell', { command: 'pwd', ...(background !== undefined ? { background } : {}) });
        expect(preview).toMatchObject({
            title: 'Running shell',
            action: 'Run shell command',
            summary: 'Foreground',
        });
    });

    it.each([undefined, '', '   ', null, 123])('uses process cwd, not session root, for omitted/invalid cwd %s', cwd => {
        expect(getToolPreview('run_shell', { command: 'pwd', cwd }).target).toBe(process.cwd());
    });

    it('expands tilde and preserves absolute shell cwd', () => {
        expect(getToolPreview('run_shell', { cwd: '~/work' }).target).toBe(path.join(os.homedir(), 'work'));
        expect(getToolPreview('run_shell', { cwd: root }).target).toBe(root);
    });

    it('falls back to process cwd for filesystem targets without a session', () => {
        session.rootPath = undefined;
        expect(getToolPreview('read_file', { filePath: 'file.txt' }).target).toBe(path.resolve('file.txt'));
    });

    it('treats null startLine/endLine as omitted in read_file previews', () => {
        const preview = getToolPreview('read_file', { filePath: 'file.txt', startLine: null, endLine: null });
        expect(preview.title).toBe('Reading file: file.txt');
        expect(preview.summary).toBe('');
    });

    it.each([
        ['read_file', { filePath: 'file.txt', startLine: 3, endLine: 8 }, 'Read file', 'file.txt'],
        ['list_directory', { dirPath: 'nested' }, 'List directory', 'nested'],
        ['create_directory', { dirPath: 'nested' }, 'Create directory', 'nested'],
        ['grep', { pattern: 'needle', directory: 'nested' }, 'Search files', 'nested'],
        ['grep', { pattern: 'needle' }, 'Search files', '.'],
        ['delete_file', { filePath: 'file.txt' }, 'Delete file', 'file.txt']
    ])('provides resolved metadata without a redundant body for %s', (tool, args, action, target) => {
        const preview = getToolPreview(tool as string, args as Record<string, any>);
        expect(preview).toMatchObject({ action, target: path.resolve(root, target as string), hasContent: false });
        expect(renderToolPreviewBody(preview, { isExpanded: false })).toBeNull();
        expect(renderToolPreviewBody(preview, { isExpanded: true })).toBeNull();
    });

    it('marks deletion destructive and preserves the legacy title', () => {
        expect(getToolPreview('delete_file', { filePath: 'file.txt' })).toMatchObject({
            title: 'Deleting file: file.txt', destructive: true, warning: 'Permanent deletion of file'
        });
    });

    it('preserves read range metadata and resolves home paths', () => {
        expect(getToolPreview('read_file', { filePath: '~/file.txt', startLine: 3 })).toMatchObject({
            title: 'Reading file: ~/file.txt (lines 3-end)',
            target: path.join(os.homedir(), 'file.txt'), summary: '(lines 3-end)'
        });
    });

    it.each([
        ['', '0 lines · +0 −0', false],
        ['one', '1 line · +1 −0', true],
        ['one\n', '1 line · +1 −0', true],
        ['one\r\ntwo\r\n', '2 lines · +2 −0', true]
    ])('previews a new file with accurate line counts for %j', (content, summary, hasContent) => {
        const preview = getToolPreview('write_file', { filePath: 'new.ts', content });
        expect(preview).toMatchObject({
            title: 'Writing to file: new.ts', action: 'Create file',
            target: path.join(root, 'new.ts'), summary, hasContent
        });
        expect(preview.warning).toBeUndefined();
        expect(textContent(renderToolPreviewBody(preview, { isExpanded: false }))).toBe(content);
    });

    it('shows replacement diffs and counts only changed lines without touching the file', () => {
        const oldContent = 'same\nold\n';
        const newContent = 'same\nnew\nextra\n';
        writeFileSync(path.join(root, 'existing.ts'), oldContent);
        const preview = getToolPreview('write_file', { filePath: 'existing.ts', content: newContent });
        expect(preview).toMatchObject({
            action: 'Replace file', warning: 'Replaces existing file',
            summary: '3 lines · +2 −1', hasContent: true
        });
        expect(renderedDiff(preview, true)).toEqual({
            diffs: [{ oldContent, newContent }], ext: 'typescript', isExpanded: true
        });
        expect(renderedDiff(preview).isExpanded).toBe(false);
        expect(readFileSync(path.join(root, 'existing.ts'), 'utf8')).toBe(oldContent);
    });

    it('distinguishes an existing empty file from a new file', () => {
        writeFileSync(path.join(root, 'empty.txt'), '');
        const preview = getToolPreview('write_file', { filePath: 'empty.txt', content: 'new\n' });
        expect(preview.action).toBe('Replace file');
        expect(renderedDiff(preview).diffs).toEqual([{ oldContent: '', newContent: 'new\n' }]);
    });

    it('previews truncating an existing file to empty as a removal diff', () => {
        writeFileSync(path.join(root, 'existing.txt'), 'one\ntwo\n');
        const preview = getToolPreview('write_file', { filePath: 'existing.txt', content: '' });
        expect(preview).toMatchObject({ action: 'Replace file', summary: '0 lines · +0 −2', hasContent: true });
        expect(renderedDiff(preview).diffs).toEqual([{ oldContent: 'one\ntwo\n', newContent: '' }]);
    });

    it('avoids empty diff bodies for identical replacements', () => {
        writeFileSync(path.join(root, 'same.txt'), 'same\n');
        const preview = getToolPreview('write_file', { filePath: 'same.txt', content: 'same\n' });
        expect(preview).toMatchObject({ action: 'Replace file', warning: 'Replaces existing file', summary: '1 line · +0 −0', hasContent: false });
        expect(renderToolPreviewBody(preview, { isExpanded: false })).toBeNull();
    });

    it('does not mislabel inspection errors as file creation', () => {
        mkdirSync(path.join(root, 'directory'));
        const preview = getToolPreview('write_file', { filePath: 'directory', content: 'new' });
        expect(preview.action).toBe('Write file');
        expect(preview.warning).toContain('Unable to inspect');
        expect(textContent(renderToolPreviewBody(preview, { isExpanded: false }))).toBe('new');
    });

    it.each([false, true])('summarizes edit blocks in array/JSON formats (JSON: %s)', asJson => {
        const diffs = [
            { oldContent: 'same\nold\n', newContent: 'same\nnew\nextra\n' },
            { oldContent: 'removed\n', newContent: '' }
        ];
        const preview = getToolPreview('edit_file', { filePath: 'edit.py', diff: asJson ? JSON.stringify(diffs) : diffs });
        expect(preview).toMatchObject({
            title: 'Editing file: edit.py', action: 'Edit file', target: path.join(root, 'edit.py'),
            summary: '2 edits · +2 −2', hasContent: true
        });
        expect(renderedDiff(preview, true)).toEqual({ diffs, ext: 'python', isExpanded: true });
    });

    it('accepts single edit objects as the edit handler does', () => {
        const diff = { oldContent: 'old', newContent: 'new' };
        const preview = getToolPreview('edit_file', { filePath: 'edit.txt', diff });
        expect(preview.summary).toBe('1 edit · +1 −1');
        expect(renderedDiff(preview).diffs).toEqual([diff]);
    });

    it.each([
        { diff: [] },
        { diff: [{ oldContent: 'same', newContent: 'same' }] }
    ])('avoids empty edit diff bodies for $diff', ({ diff }) => {
        const preview = getToolPreview('edit_file', { filePath: 'edit.txt', diff });
        expect(preview.hasContent).toBe(false);
        expect(renderToolPreviewBody(preview, { isExpanded: false })).toBeNull();
    });

    it.each(['list_shell', 'unknown_tool', 'abort_subagent', 'get_subagent_results', 'manage_shell'])('avoids empty bodies for %s', tool => {
        const preview = getToolPreview(tool, {});
        expect(preview.hasContent).toBe(false);
        expect(renderToolPreviewBody(preview, { isExpanded: false })).toBeNull();
    });

    it('preserves code preview truncation and expansion', () => {
        const content = Array.from({ length: 60 }, (_, i) => `line ${i + 1}`).join('\n');
        const preview = getToolPreview('write_file', { filePath: 'long.txt', content });
        const collapsed = textContent(renderToolPreviewBody(preview, { isExpanded: false }));
        expect(collapsed).toContain('line 50');
        expect(collapsed).not.toContain('line 51');
        expect(collapsed).toContain('10 more lines');
        const expanded = textContent(renderToolPreviewBody(preview, { isExpanded: true }));
        expect(expanded).toContain('line 60');
        expect(expanded).toContain('collapse back to chat');
    });

    describe('task tool previews', () => {
        it('previews single and multi-item create_tasks (including JSON-stringified tasks)', () => {
            const single = getToolPreview('create_tasks', {
                tasks: [{ name: 'Add tests', description: 'Cover previews' }],
            });
            expect(single).toMatchObject({
                title: 'Creating task: Add tests',
                action: 'Create task',
                target: 'Add tests',
                summary: 'Cover previews',
                hasContent: false,
            });
            expect(renderToolPreviewBody(single, { isExpanded: false })).toBeNull();

            const multi = getToolPreview('create_tasks', {
                tasks: JSON.stringify([{ name: 'First' }, { name: 'Second' }]),
            });
            expect(multi).toMatchObject({
                title: 'Creating 2 tasks',
                action: 'Create tasks',
                target: 'First, Second',
                summary: '2 tasks',
                hasContent: false,
            });
        });

        it('previews single, multi-item, nested, and legacy update_task(s)', () => {
            const single = getToolPreview('update_tasks', {
                tasks: [{ id: 't1', status: 'completed' }],
            });
            expect(single).toMatchObject({
                title: 'Updating task: t1 → completed',
                action: 'Update task',
                target: 't1',
                summary: 'status → completed',
                hasContent: false,
            });

            const multi = getToolPreview('update_tasks', {
                tasks: [
                    { id: 't1', status: 'completed' },
                    { id: 't2', updates: { status: 'in-progress' } },
                ],
            });
            expect(multi).toMatchObject({
                title: 'Updating 2 tasks',
                action: 'Update tasks',
                target: 't1, t2',
                summary: 'completed, in-progress',
                hasContent: false,
            });

            const legacy = getToolPreview('update_task', {
                id: 't1',
                updates: { status: 'completed' },
            });
            expect(legacy).toMatchObject({
                title: 'Updating task: t1 → completed',
                action: 'Update task',
                target: 't1',
                summary: 'status → completed',
                hasContent: false,
            });
        });

        it('previews single and multi-item delete_tasks (including JSON-stringified ids)', () => {
            const single = getToolPreview('delete_tasks', { ids: ['t1'] });
            expect(single).toMatchObject({
                title: 'Deleting task: t1',
                action: 'Delete task',
                target: 't1',
                summary: '',
                hasContent: false,
            });
            expect(renderToolPreviewBody(single, { isExpanded: false })).toBeNull();

            const multi = getToolPreview('delete_tasks', { ids: JSON.stringify(['t1', 't2']) });
            expect(multi).toMatchObject({
                title: 'Deleting 2 tasks',
                action: 'Delete tasks',
                target: 't1, t2',
                summary: '2 tasks',
                hasContent: false,
            });
        });

        it('previews get_tasks cleanly', () => {
            const preview = getToolPreview('get_tasks', {});
            expect(preview).toMatchObject({
                title: 'Getting tasks',
                action: 'Get tasks',
                hasContent: false,
            });
            expect(renderToolPreviewBody(preview, { isExpanded: false })).toBeNull();
        });
    });
});
