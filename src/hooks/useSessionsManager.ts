import { useState, useCallback, useEffect } from 'react';
import {
    listSessions,
    loadSession,
    createSession,
    deleteSession,
    ensureSessionFolders,
    getSessionPath,
    type SessionSummary,
    type Session,
} from '../state/sessions.js';

interface UseSessionsManagerOptions {
    /** Id of the session currently in use, marked active in the list. */
    activeSessionId: string;
    /** Workspace path new sessions are created against. */
    rootPath: string;
    /** Swaps the active session in the store. */
    onSessionChange: (session: Session) => void;
}

interface UseSessionsManagerReturn {
    sessions: SessionSummary[];
    loading: boolean;
    error: string | null;
    clearError: () => void;
    selectedIndex: number;
    setSelectedIndex: (index: number) => void;
    deleteConfirm: string | null;
    setDeleteConfirm: (id: string | null) => void;
    refresh: () => Promise<void>;
    resumeSession: (id: string) => Promise<void>;
    startNewSession: () => Promise<void>;
    deleteSessionById: (id: string) => Promise<void>;
}

export function useSessionsManager({
    activeSessionId,
    rootPath,
    onSessionChange,
}: UseSessionsManagerOptions): UseSessionsManagerReturn {
    const [sessions, setSessions] = useState<SessionSummary[]>([]);
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [selectedIndex, setSelectedIndex] = useState(0);
    const [deleteConfirm, setDeleteConfirm] = useState<string | null>(null);

    const refresh = useCallback(async () => {
        setLoading(true);
        try {
            const found = await listSessions();
            setSessions(found);
            // Keep the cursor anchored to a still-present row after a delete.
            setSelectedIndex(prev => (found.length === 0 ? 0 : Math.min(prev, found.length - 1)));
        } catch (err: any) {
            setError(err?.message || String(err));
        } finally {
            setLoading(false);
        }
    }, []);

    useEffect(() => {
        void refresh();
    }, [refresh]);

    const resumeSession = useCallback(async (id: string) => {
        setError(null);
        try {
            const loaded = await loadSession(getSessionPath(id));
            if (!loaded) {
                setError(`Session "${id}" could not be loaded.`);
                return;
            }
            await ensureSessionFolders(loaded.id);
            onSessionChange(loaded);
        } catch (err: any) {
            setError(err?.message || String(err));
        }
    }, [onSessionChange]);

    const startNewSession = useCallback(async () => {
        setError(null);
        try {
            const created = await createSession(rootPath);
            if (!created) {
                setError('Failed to create a new session.');
                return;
            }
            onSessionChange(created);
            await refresh();
            // Jump to the freshly created session at the top of the list.
            setSelectedIndex(0);
        } catch (err: any) {
            setError(err?.message || String(err));
        }
    }, [onSessionChange, refresh, rootPath]);

    const deleteSessionById = useCallback(async (id: string) => {
        setError(null);
        try {
            await deleteSession(getSessionPath(id));
            const remaining = await listSessions();
            setSessions(remaining);
            setSelectedIndex(prev => (remaining.length === 0 ? 0 : Math.min(prev, remaining.length - 1)));
        } catch (err: any) {
            setError(err?.message || String(err));
        } finally {
            setDeleteConfirm(null);
        }
    }, []);

    return {
        sessions,
        loading,
        error,
        clearError: () => setError(null),
        selectedIndex,
        setSelectedIndex,
        deleteConfirm,
        setDeleteConfirm,
        refresh,
        resumeSession,
        startNewSession,
        deleteSessionById,
    };
}
