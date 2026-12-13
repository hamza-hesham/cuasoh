import { type Session, saveSession, getSessionPath } from "./sessions.js";

type Listener = () => void;

let currentSession: Session | null = null;
let persistEnabled = true;
const listeners = new Set<Listener>();

export const sessionStore = {
    getSnapshot: () => currentSession,
    isPersistenceEnabled: () => persistEnabled,
    setPersistence: (enabled: boolean) => {
        persistEnabled = enabled;
    },
    subscribe: (listener: Listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
    },
    updateSession: (updater: (prev: Session | null) => Session) => {
        if (!currentSession) return;
        const updated = updater(currentSession);
        currentSession = updated;
        if (persistEnabled) {
            saveSession(updated, getSessionPath(updated.id)).catch(err => {
                console.error("Error saving session:", err);
            });
        }
        listeners.forEach(l => l());
    },
    _setSession: (session: Session | null, options?: { persist?: boolean | undefined }) => {
        persistEnabled = options?.persist ?? true;
        currentSession = session;
        listeners.forEach(l => l());
    }
};
