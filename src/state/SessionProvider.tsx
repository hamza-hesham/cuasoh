import { useSyncExternalStore, useEffect, useState } from "react";
import { Box, Text } from "ink";
import { type Session, createSession, getSessionPath, loadSession, ensureSessionFolders } from "../state/sessions.js";
import { sessionStore } from "./sessionStore.js";

export { sessionStore };

const SESSION_ROOT_PATH = process.cwd();

export function SessionProvider({ children, initialSessionId }: { children: React.ReactNode, initialSessionId?: string | undefined }) {
    const session = useSyncExternalStore(sessionStore.subscribe, sessionStore.getSnapshot, sessionStore.getSnapshot);
    const [error, setError] = useState<string | null>(null);

    useEffect(() => {
        const initSession = async () => {
            if (!sessionStore.getSnapshot()) {
                if (initialSessionId) {
                    const loaded = await loadSession(getSessionPath(initialSessionId));
                    if (loaded) {
                        await ensureSessionFolders(loaded.id);
                        sessionStore._setSession(loaded);
                        return;
                    } else {
                        setError(`Session configuration for ${initialSessionId} not found or corrupted.`);
                        return;
                    }
                }
                const newSession = await createSession(SESSION_ROOT_PATH);
                sessionStore._setSession(newSession || null);
            }
        }
        initSession();
    }, [initialSessionId]);

    if (error) {
        return <Box padding={1}><Text color="red">{error}</Text></Box>;
    }

    if (!session) {
        return null;
    }

    return <>{children}</>;
}

export interface SessionContextValue {
    session: Session;
    updateSession: (updater: (prev: Session | null) => Session) => void;
}

export const useSession = (): SessionContextValue => {
    const session = useSyncExternalStore(sessionStore.subscribe, sessionStore.getSnapshot, sessionStore.getSnapshot);
    if (!session) {
        throw new Error("useSession must be used within a SessionProvider");
    }
    return { session, updateSession: sessionStore.updateSession };
};