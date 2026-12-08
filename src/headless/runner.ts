import { randomUUID } from "crypto";
import * as fs from "fs/promises";
import type {
    ChatMessage,
    AIProvider,
    ToolDefinition,
    ToolCall,
    ProviderConnectionConfig,
    ReasoningEffortLevel,
} from "../providers/types.js";
import { runAgentLoop, type AgentEvent } from "../helpers/agentLoop.js";
import { buildModeContext, DEFAULT_AGENT_MODE, type AgentMode } from "../agents/modes.js";
import { buildEffectiveMessages } from "../helpers/compaction.js";
import { sessionStore } from "../state/SessionProvider.js";
import {
    type Session,
    ensureSessionFolders,
    saveSession,
    getSessionPath,
    getSessionDir,
    loadSession,
    deleteSessionDir,
    trackEphemeralSession,
} from "../state/sessions.js";
import { toolRegistry } from "../tools/registry.js";
import { setupTools } from "../tools/setup.js";
import { getProvider, listProviders, registerProvider } from "../providers/registry.js";
import { OpenAIProvider } from "../providers/openai.js";
import { loadConfig, type AppConfig } from "../config.js";
import { migrateLayout } from "../state/paths.js";
import { initializeModelCache } from "../helpers/modelsSync.js";
import { resolveModel, reconcileEffort } from "../helpers/models.js";
import { getSystemPrompt } from "../constants/prompts.js";
import { addAllowedDir } from "../tools/guards/path-safety.js";
import { getResolvedSettings } from "../helpers/settings.js";
import { taskManager } from "../tools/shell/ShellTaskManager.js";
import { subAgentManager } from "../tools/subagent/manager.js";
import {
    addShellApprovalRules,
    classifyShellCommand,
    shellSafetyGuard,
    type ClassifyShellCommandOptions,
    type ShellApprovalRule,
} from "../tools/guards/shell-classifier.js";
import type {
    AskUserCallback,
    AskUserRequest,
    AskUserResponse,
    ConfirmationCallback,
    GuardVerdict,
    ToolContext,
    ToolResult,
    ToolRuntimeOverrides,
} from "../tools/types.js";
import type { ToolPreview } from "../tools/utils/getToolPreview.js";
import type {
    HeadlessAskUserHandler,
    HeadlessConfirmationContext,
    HeadlessConfirmationDecision,
    HeadlessConfirmationHandler,
    HeadlessRunResult,
    HeadlessRunnerOptions,
    HeadlessRuntimeInfo,
    RecordedClassifierVerdict,
    RecordedConfirmation,
    RecordedUserQuestion,
    ExecutedToolResult,
} from "./types.js";

function cloneSession(source: Session): Session {
    return {
        ...source,
        messages: [...source.messages],
        flags: [...(source.flags ?? [])],
        tasks: [...(source.tasks ?? [])],
        settings: {
            ...source.settings,
            ...(source.settings?.allowedDirs
                ? { allowedDirs: [...source.settings.allowedDirs] }
                : {}),
            ...(source.settings?.shellApprovalRules
                ? { shellApprovalRules: [...source.settings.shellApprovalRules] }
                : {}),
        },
    };
}

function resolveConnectionConfigFromApp(
    config: AppConfig | undefined,
    providerName: string
): ProviderConnectionConfig | undefined {
    if (config?.providers?.[providerName]) {
        return config.providers[providerName];
    }
    if ((config as any)?.apiKey || (config as any)?.baseUrl) {
        const cfg: ProviderConnectionConfig = {};
        if ((config as any).apiKey) cfg.apiKey = (config as any).apiKey;
        if ((config as any).baseUrl) cfg.baseUrl = (config as any).baseUrl;
        return cfg;
    }
    return undefined;
}

/**
 * Headless runner for Lite Code.
 * Executes agent sessions programmatically without TUI/Ink mounting.
 * Full integration with Auto Mode, Tool Guards, and 3-Tier Shell Classifier.
 */
export class HeadlessRunner {
    private options: HeadlessRunnerOptions;
    private session: Session | null = null;
    private provider: AIProvider | null = null;
    private model: string = "";
    private providerConfig: ProviderConnectionConfig | undefined = undefined;
    private tools: ToolDefinition[] = [];
    private recordedConfirmations: RecordedConfirmation[] = [];
    private recordedUserQuestions: RecordedUserQuestion[] = [];
    private recordedClassifierVerdicts: RecordedClassifierVerdict[] = [];
    private activeTurnController: AbortController | null = null;
    private globalAbortListener: (() => void) | null = null;
    private persistSession: boolean;
    private ownsEphemeralDir: boolean = false;
    private initialized: boolean = false;
    private disposed: boolean = false;

    constructor(options: HeadlessRunnerOptions = {}) {
        this.options = { ...options };
        this.persistSession = options.persistSession ?? false;
        if (options.signal) {
            this.globalAbortListener = () => this.abort();
            if (!options.signal.aborted) {
                options.signal.addEventListener("abort", this.globalAbortListener, { once: true });
            }
        }
    }

    /**
     * Initializes tools, provider, model cache, and active session.
     * Safe to call multiple times (idempotent).
     */
    public async init(): Promise<void> {
        if (this.disposed) {
            throw new Error("HeadlessRunner has been disposed.");
        }
        if (this.initialized) return;

        await initializeModelCache().catch(() => false);
        this.persistSession = this.options.persistSession ?? false;

        // 1. Resolve provider, model, and register tools
        if (this.options.provider) {
            setupTools();
            this.provider = this.options.provider;
            this.model = this.options.model ?? "default-model";
            this.providerConfig = this.options.providerConfig;
        } else {
            await migrateLayout().catch(() => {});
            const config = await loadConfig();

            // Self-register any custom providers configured in config (e.g. vercel, openrouter, custom endpoints)
            if (config?.providers) {
                const knownProviders = new Set(listProviders().map(p => p.name));
                for (const providerName of Object.keys(config.providers)) {
                    if (!knownProviders.has(providerName)) {
                        const newProvider = new OpenAIProvider();
                        newProvider.name = providerName;
                        newProvider.displayName = providerName;
                        registerProvider(providerName, newProvider);
                    }
                }
            }

            setupTools(config);

            let providerName: string;
            if (this.options.providerName) {
                providerName = this.options.providerName;
                this.provider = getProvider(providerName);
            } else {
                providerName = config?.activeProvider || "ollama";
                try {
                    this.provider = getProvider(providerName);
                } catch {
                    const candidates = Object.keys(config?.providers ?? {}).filter(n => {
                        try {
                            getProvider(n);
                            return true;
                        } catch {
                            return false;
                        }
                    });
                    const fallbackName = candidates[0] ?? "ollama";
                    try {
                        this.provider = getProvider(fallbackName);
                        providerName = fallbackName;
                    } catch {
                        const all = listProviders();
                        if (all.length > 0 && all[0]) {
                            this.provider = getProvider(all[0].name);
                            providerName = all[0].name;
                        }
                    }
                }
            }

            if (!this.provider) {
                throw new Error("No AI provider available for HeadlessRunner.");
            }

            this.model = this.options.model || config?.model || "default-model";
            this.providerConfig =
                this.options.providerConfig ?? resolveConnectionConfigFromApp(config, providerName);
        }

        this.tools = this.options.tools ?? toolRegistry.getDefinitions();

        // 2. Resolve model context length and default reasoning effort
        const resolvedModelMeta = resolveModel(this.model);
        let resolvedContextLength = resolvedModelMeta.contextLength;
        if (
            resolvedContextLength === undefined &&
            this.provider.getModelInfo &&
            this.model &&
            this.model !== "default-model" &&
            this.provider.isConfigured(this.providerConfig)
        ) {
            try {
                const info = await this.provider.getModelInfo(this.model, this.providerConfig);
                if (info?.contextLength !== undefined) {
                    resolvedContextLength = info.contextLength;
                }
            } catch {
                // Keep default fallback when model metadata endpoint is unreachable
            }
        }
        const defaultContextLength = resolvedContextLength ?? 131_072;

        // 3. Resolve or initialize session
        let loadedOrProvided: Session | null = null;
        if (this.options.session) {
            loadedOrProvided = cloneSession(this.options.session);
        } else if (this.options.sessionId) {
            try {
                const loaded = await loadSession(getSessionPath(this.options.sessionId), {
                    trackLive: this.persistSession,
                });
                if (loaded) {
                    loadedOrProvided = loaded;
                }
            } catch {
                // Fall back to creating session with specified id
            }
        }

        if (loadedOrProvided) {
            const mergedAllowedDirs = this.options.allowedDirs
                ? Array.from(
                      new Set([
                          ...(loadedOrProvided.settings?.allowedDirs ?? []),
                          ...this.options.allowedDirs,
                      ])
                  )
                : loadedOrProvided.settings?.allowedDirs;

            const mergedRules = this.options.shellApprovalRules
                ? [
                      ...(loadedOrProvided.settings?.shellApprovalRules ?? []),
                      ...this.options.shellApprovalRules,
                  ]
                : loadedOrProvided.settings?.shellApprovalRules;

            let messages = [...loadedOrProvided.messages];
            if (this.options.systemPrompt !== undefined) {
                const sysIdx = messages.findIndex(m => m.role === "system");
                if (this.options.systemPrompt) {
                    const sysMsg: ChatMessage = {
                        role: "system",
                        content: this.options.systemPrompt,
                        metadata: { time: new Date().toISOString() },
                    };
                    if (sysIdx !== -1) {
                        messages[sysIdx] = sysMsg;
                    } else {
                        messages = [sysMsg, ...messages];
                    }
                } else if (sysIdx !== -1) {
                    messages.splice(sysIdx, 1);
                }
            }

            this.session = {
                ...loadedOrProvided,
                rootPath: this.options.projectRoot ?? loadedOrProvided.rootPath,
                agentMode: this.options.agentMode ?? loadedOrProvided.agentMode,
                messages,
                settings: {
                    ...loadedOrProvided.settings,
                    ...(this.options.autoAcceptEdits !== undefined
                        ? { autoAcceptEdits: this.options.autoAcceptEdits }
                        : {}),
                    ...(this.options.skipPermissions !== undefined
                        ? { skipPermissions: this.options.skipPermissions }
                        : {}),
                    ...(mergedAllowedDirs !== undefined
                        ? { allowedDirs: mergedAllowedDirs }
                        : {}),
                    ...(mergedRules !== undefined
                        ? { shellApprovalRules: mergedRules }
                        : {}),
                },
            };
        } else {
            const sessionId = this.options.sessionId ?? randomUUID().slice(0, 8);
            const rootPath = this.options.projectRoot ?? process.cwd();
            const agentMode: AgentMode = this.options.agentMode ?? "build";
            const skipPermissions = this.options.skipPermissions ?? false;
            const autoAcceptEdits = this.options.autoAcceptEdits ?? true;
            const allowedDirs = this.options.allowedDirs ? [...this.options.allowedDirs] : [];
            const shellApprovalRules = this.options.shellApprovalRules
                ? [...this.options.shellApprovalRules]
                : [];

            const initialMessages: ChatMessage[] = [];
            if (this.options.systemPrompt !== undefined) {
                if (this.options.systemPrompt) {
                    initialMessages.push({
                        role: "system",
                        content: this.options.systemPrompt,
                        metadata: { time: new Date().toISOString() },
                    });
                }
            } else if (this.options.useDefaultSystemPrompt !== false) {
                const defaultPrompt = await getSystemPrompt(sessionId, rootPath);
                initialMessages.push({
                    role: "system",
                    content: defaultPrompt,
                    metadata: { time: new Date().toISOString() },
                });
            }

            const defaultEffort = resolvedModelMeta.defaultEffort;

            this.session = {
                id: sessionId,
                createdAt: new Date().toISOString(),
                updatedAt: new Date().toISOString(),
                tokensIn: 0,
                tokensOut: 0,
                tokensCache: 0,
                lastPromptTokens: 0,
                contextLength: defaultContextLength,
                messages: initialMessages,
                tasks: [],
                flags: [],
                agentMode,
                rootPath,
                settings: {
                    autoAcceptEdits,
                    skipPermissions,
                    allowedDirs,
                    shellApprovalRules,
                    ...(defaultEffort ? { reasoningEffort: defaultEffort } : {}),
                },
            };
        }

        let sessionDirExisted = false;
        try {
            await fs.access(getSessionDir(this.session.id));
            sessionDirExisted = true;
        } catch {
            sessionDirExisted = false;
        }

        this.ownsEphemeralDir = !this.persistSession && !sessionDirExisted;
        const shouldWrite = this.shouldWriteSession();

        if (this.ownsEphemeralDir) {
            trackEphemeralSession(this.session.id);
        }

        if (shouldWrite) {
            await ensureSessionFolders(this.session.id);
        }

        // Synchronize into the global sessionStore so guards and tools access this session
        sessionStore._setSession(this.session, { persist: shouldWrite });

        if (shouldWrite) {
            await saveSession(this.session, getSessionPath(this.session.id), { immediate: true });
        }

        this.initialized = true;
    }

    private shouldWriteSession(): boolean {
        return this.persistSession || this.ownsEphemeralDir;
    }

    /**
     * Returns the active session snapshot owned by this runner.
     */
    public getSession(): Session {
        const storeSnapshot = sessionStore.getSnapshot();
        if (this.session && storeSnapshot && storeSnapshot.id === this.session.id) {
            this.session = storeSnapshot;
            return storeSnapshot;
        }
        if (!this.session) {
            throw new Error("HeadlessRunner not initialized. Call init() or run() first.");
        }
        return this.session;
    }

    /**
     * Returns resolved runtime metadata for the active runner and session.
     */
    public getRuntimeInfo(): HeadlessRuntimeInfo {
        const session = this.getSession();
        const resolved = getResolvedSettings(session.settings);
        return {
            sessionId: session.id,
            providerName: this.provider?.name ?? this.options.providerName ?? "unknown",
            model: this.model || this.options.model || "unknown",
            rootPath: session.rootPath,
            agentMode: session.agentMode,
            autoAcceptEdits: resolved.autoAcceptEdits,
            skipPermissions: resolved.skipPermissions,
        };
    }

    private syncSessionToStore(): void {
        if (!this.session || this.disposed) return;
        const shouldPersist = this.shouldWriteSession();
        const snap = sessionStore.getSnapshot();
        if (!snap || snap.id !== this.session.id) {
            sessionStore._setSession(this.session, { persist: shouldPersist });
        } else {
            sessionStore.setPersistence(shouldPersist);
        }
    }

    private updateCurrentSession(updater: (prev: Session) => Session): Session {
        if (this.disposed) {
            const next = updater(this.getSession());
            this.session = next;
            return next;
        }
        this.syncSessionToStore();
        const current = this.getSession();
        const next = updater(current);
        this.session = next;
        sessionStore.updateSession(prev => (prev && prev.id === next.id ? next : prev!));
        return next;
    }

    private getRuntimeOverrides(
        requestToolConfirmation?: ConfirmationCallback,
        turnOptions?: Partial<HeadlessRunnerOptions>,
        requestUserInput?: AskUserCallback
    ): ToolRuntimeOverrides {
        const activeProvider = turnOptions?.provider ?? this.provider ?? undefined;
        const activeProviderConfig = turnOptions?.providerConfig ?? this.providerConfig;
        const activeModel = turnOptions?.model ?? this.model;
        return {
            ...(activeProvider ? { provider: activeProvider } : {}),
            ...(activeProviderConfig !== undefined ? { providerConfig: activeProviderConfig } : {}),
            ...(activeModel ? { model: activeModel } : {}),
            ...(requestToolConfirmation ? { requestToolConfirmation } : {}),
            ...(requestUserInput ? { requestUserInput } : {}),
        };
    }

    /**
     * Toggles or sets Auto Mode (autoAcceptEdits).
     */
    public setAutoMode(enabled: boolean): void {
        this.updateCurrentSession(prev => ({
            ...prev,
            settings: { ...prev.settings, autoAcceptEdits: enabled },
            updatedAt: new Date().toISOString(),
        }));
    }

    /**
     * Checks whether Auto Mode is currently active.
     */
    public isAutoMode(): boolean {
        return getResolvedSettings(this.getSession().settings).autoAcceptEdits;
    }

    /**
     * Toggles or sets the skip permissions setting (skipPermissions).
     */
    public setSkipPermissions(enabled: boolean): void {
        this.updateCurrentSession(prev => ({
            ...prev,
            settings: { ...prev.settings, skipPermissions: enabled },
            updatedAt: new Date().toISOString(),
        }));
    }

    /**
     * Checks whether the skip permissions setting is currently enabled.
     */
    public isSkipPermissions(): boolean {
        return getResolvedSettings(this.getSession().settings).skipPermissions;
    }

    /**
     * Sets the agent mode ("build" | "plan").
     */
    public setAgentMode(mode: AgentMode): void {
        this.updateCurrentSession(prev => ({
            ...prev,
            agentMode: mode,
            updatedAt: new Date().toISOString(),
        }));
    }

    /**
     * Adds an allowed directory to the active session.
     */
    public addAllowedDir(dir: string): string {
        this.syncSessionToStore();
        const normalized = addAllowedDir(dir);
        this.session = this.getSession();
        return normalized;
    }

    /**
     * Registers session approval rules for shell commands.
     */
    public addShellApprovalRules(rules: ShellApprovalRule[]): ShellApprovalRule[] {
        this.syncSessionToStore();
        const updated = addShellApprovalRules(rules);
        this.session = this.getSession();
        return updated;
    }

    /**
     * Updates the confirmation policy / callback.
     */
    public setConfirmationHandler(
        handler: HeadlessConfirmationHandler | "approve-all" | "reject-all"
    ): void {
        this.options.onConfirm = handler;
    }

    /**
     * Updates the ask_user handler / policy.
     */
    public setAskUserHandler(
        handler: HeadlessAskUserHandler | "cancel" | undefined
    ): void {
        this.options.onAskUser = handler;
    }

    /**
     * Returns all confirmations recorded across runs in this runner instance.
     */
    public getRecordedConfirmations(): RecordedConfirmation[] {
        return [...this.recordedConfirmations];
    }

    /**
     * Returns all ask_user prompts recorded across runs in this runner instance.
     */
    public getRecordedUserQuestions(): RecordedUserQuestion[] {
        return [...this.recordedUserQuestions];
    }

    /**
     * Returns all classifier verdicts recorded across runs in this runner instance.
     */
    public getRecordedClassifierVerdicts(): RecordedClassifierVerdict[] {
        return [...this.recordedClassifierVerdicts];
    }

    /**
     * Directly evaluates a shell command against the 3-tier classifier using the runner's session context.
     */
    public async classifyShellCommand(
        command: string,
        overrides?: Partial<ClassifyShellCommandOptions>
    ) {
        await this.init();
        this.syncSessionToStore();
        const sess = this.getSession();
        const signal = this.activeTurnController?.signal ?? this.options.signal;
        return classifyShellCommand({
            command,
            cwd: sess.rootPath,
            projectRoot: sess.rootPath,
            sessionId: sess.id,
            allowedDirs: sess.settings?.allowedDirs,
            agentMode: sess.agentMode,
            messages: sess.messages,
            ...(this.provider && !overrides?.llmDeps
                ? {
                      llmDeps: {
                          provider: this.provider,
                          ...(this.providerConfig !== undefined
                              ? { providerConfig: this.providerConfig }
                              : {}),
                          model: this.model,
                      },
                  }
                : {}),
            ...(signal ? { signal } : {}),
            ...overrides,
        });
    }

    /**
     * Directly evaluates a shell command against the full shellSafetyGuard.
     */
    public async evaluateShellGuard(
        command: string,
        cwd?: string,
        ctxOverrides?: Partial<ToolContext>
    ): Promise<GuardVerdict> {
        await this.init();
        this.syncSessionToStore();
        const sess = this.getSession();
        const signal = this.activeTurnController?.signal ?? this.options.signal;
        const toolCtx: ToolContext = {
            agentId: "main",
            agentRole: "main",
            sessionId: sess.id,
            messages: sess.messages,
            ...(signal ? { signal } : {}),
            runtimeOverrides: this.getRuntimeOverrides(),
            ...ctxOverrides,
        };
        return shellSafetyGuard({ command, ...(cwd ? { cwd } : {}) }, toolCtx);
    }

    /**
     * Directly dispatches a tool through toolRegistry using this runner's session and confirmation handler.
     */
    public async dispatchTool(
        name: string,
        args: Record<string, any> | string,
        ctxOverrides?: Partial<ToolContext>
    ): Promise<ToolResult> {
        await this.init();
        this.syncSessionToStore();
        const sess = this.getSession();
        const requestConfirmation = this.createConfirmationCallback();
        const requestUserInput = this.createAskUserCallback();
        const signal = this.activeTurnController?.signal ?? this.options.signal;
        const toolCtx: ToolContext = {
            agentId: "main",
            agentRole: "main",
            sessionId: sess.id,
            messages: sess.messages,
            ...(signal ? { signal } : {}),
            ...(requestUserInput ? { requestUserInput } : {}),
            runtimeOverrides: this.getRuntimeOverrides(requestConfirmation, undefined, requestUserInput),
            ...ctxOverrides,
        };
        const parsedArgs =
            typeof args === "string"
                ? (() => {
                      try {
                          return JSON.parse(args);
                      } catch {
                          return {};
                      }
                  })()
                : args;
        return toolRegistry.dispatch(name, parsedArgs, toolCtx, requestConfirmation);
    }

    /**
     * Aborts any in-flight execution, including active subagents and main shell tasks.
     */
    public abort(): void {
        this.activeTurnController?.abort();

        for (const agent of subAgentManager.getAll()) {
            if (agent.status === "running") {
                subAgentManager.abort(agent.id);
            }
        }
        taskManager.killTasksByOwner("main");
    }

    /**
     * Aborts active work, cleans up listeners and shell tasks, flushes persisted sessions,
     * and clears global sessionStore if owned by this runner.
     */
    public async dispose(): Promise<void> {
        if (this.disposed) return;
        this.disposed = true;

        if (this.options.signal && this.globalAbortListener) {
            this.options.signal.removeEventListener("abort", this.globalAbortListener);
        }
        this.globalAbortListener = null;

        this.abort();
        taskManager.cleanup();

        const latestSession = this.session ? this.getSession() : null;
        if (latestSession) {
            this.session = latestSession;
        }

        if (latestSession && sessionStore.getSnapshot()?.id === latestSession.id) {
            sessionStore._setSession(null);
        }

        if (this.persistSession && latestSession) {
            await saveSession(latestSession, getSessionPath(latestSession.id), { immediate: true });
        } else if (this.ownsEphemeralDir && latestSession) {
            this.ownsEphemeralDir = false;
            await deleteSessionDir(getSessionDir(latestSession.id));
        }
    }

    /**
     * Runs a single turn with the given user prompt.
     * Streams through `runAgentLoop`, tracking all chunks, tool executions,
     * confirmation prompts, and classifier verdicts.
     */
    public async run(
        prompt: string,
        turnOptions?: Partial<HeadlessRunnerOptions>
    ): Promise<HeadlessRunResult> {
        if (this.disposed) {
            throw new Error("HeadlessRunner has been disposed.");
        }

        const turnController = new AbortController();
        const abortListener = () => turnController.abort();

        if (this.options.signal?.aborted || turnOptions?.signal?.aborted) {
            turnController.abort();
            return {
                sessionId: this.session?.id ?? this.options.sessionId ?? "",
                status: "aborted",
                prompt,
                finalText: "",
                messages: this.session ? [...this.session.messages] : [],
                turnMessages: [],
                toolCalls: [],
                toolResults: [],
                confirmations: [],
                userQuestions: [],
                classifierVerdicts: [],
            };
        }

        this.activeTurnController = turnController;
        if (turnOptions?.signal) {
            turnOptions.signal.addEventListener("abort", abortListener, { once: true });
        }

        try {
            await this.init();
        } catch (err) {
            if (turnOptions?.signal) {
                turnOptions.signal.removeEventListener("abort", abortListener);
            }
            if (this.activeTurnController === turnController) {
                this.activeTurnController = null;
            }
            throw err;
        }

        if (turnController.signal.aborted || this.options.signal?.aborted) {
            turnController.abort();
            if (turnOptions?.signal) {
                turnOptions.signal.removeEventListener("abort", abortListener);
            }
            if (this.activeTurnController === turnController) {
                this.activeTurnController = null;
            }
            const currentSess = this.getSession();
            return {
                sessionId: currentSess.id,
                status: "aborted",
                prompt,
                finalText: "",
                messages: [...currentSess.messages],
                turnMessages: [],
                toolCalls: [],
                toolResults: [],
                confirmations: [],
                userQuestions: [],
                classifierVerdicts: [],
            };
        }

        this.syncSessionToStore();
        let session = this.getSession();

        const hadAutoOverride = turnOptions?.autoAcceptEdits !== undefined;
        const prevAutoAcceptEdits = session.settings?.autoAcceptEdits;
        const hadSkipOverride = turnOptions?.skipPermissions !== undefined;
        const prevSkipPermissions = session.settings?.skipPermissions;
        const hadModeOverride = turnOptions?.agentMode !== undefined;
        const prevAgentMode = session.agentMode;
        const appliedTurnMode = turnOptions?.agentMode;

        if (hadAutoOverride) {
            this.setAutoMode(turnOptions!.autoAcceptEdits!);
        }
        if (hadSkipOverride) {
            this.setSkipPermissions(turnOptions!.skipPermissions!);
        }
        if (hadModeOverride && appliedTurnMode) {
            this.setAgentMode(appliedTurnMode);
        }

        session = this.getSession();
        const liveMode = session.agentMode ?? this.options.agentMode ?? DEFAULT_AGENT_MODE;
        const visibleHistory = buildEffectiveMessages(session.messages, session.flags ?? []);
        const userMessage: ChatMessage = {
            role: "user",
            content: prompt.trim(),
            metadata: {
                time: new Date().toISOString(),
                modeContext: buildModeContext(liveMode, visibleHistory),
            },
        };

        const startMessageIndex = session.messages.length;
        session = this.updateCurrentSession(prev => ({
            ...prev,
            messages: [...prev.messages, userMessage],
            updatedAt: new Date().toISOString(),
        }));

        const turnConfirmations: RecordedConfirmation[] = [];
        const turnUserQuestions: RecordedUserQuestion[] = [];
        const turnClassifierVerdicts: RecordedClassifierVerdict[] = [];
        const executedTools: ExecutedToolResult[] = [];

        const requestToolConfirmation = this.createConfirmationCallback(
            turnOptions,
            turnConfirmations
        );
        const requestUserInput = this.createAskUserCallback(
            turnOptions,
            turnUserQuestions
        );
        const effectiveAskUserHandler = turnOptions?.onAskUser ?? this.options.onAskUser;
        const effectiveTools =
            turnOptions?.tools ??
            (this.options.tools
                ? this.tools
                : typeof effectiveAskUserHandler === "function"
                  ? this.tools
                  : this.tools.filter(t => t.function.name !== "ask_user"));

        const activeProvider = turnOptions?.provider ?? this.provider!;
        const activeProviderConfig = turnOptions?.providerConfig ?? this.providerConfig;
        const activeModel = turnOptions?.model ?? this.model;
        const resolvedModel = resolveModel(activeModel);
        const activeEffort =
            turnOptions?.reasoningEffort ??
            this.options.reasoningEffort ??
            (reconcileEffort(resolvedModel.supportedEfforts, session.settings?.reasoningEffort) as
                | ReasoningEffortLevel
                | undefined);
        const activeThinking =
            turnOptions?.thinking ??
            this.options.thinking ??
            (resolvedModel.reasoning && activeEffort !== "none");

        const effectiveMaxSteps = turnOptions?.maxSteps ?? this.options.maxSteps;
        const effectiveTimeoutMs = turnOptions?.timeoutMs ?? this.options.timeoutMs;

        let timedOut = false;
        let timeoutHandle: ReturnType<typeof setTimeout> | undefined = undefined;
        if (effectiveTimeoutMs !== undefined && effectiveTimeoutMs > 0) {
            timeoutHandle = setTimeout(() => {
                timedOut = true;
                this.abort();
            }, effectiveTimeoutMs);
        }

        let status: "completed" | "aborted" | "error" = "completed";
        let errorText: string | undefined = undefined;
        let finalText = "";
        let finalThinking: string | undefined = undefined;
        let usageData = undefined as HeadlessRunResult["usage"];

        try {
            const resolvedSettings = getResolvedSettings(session.settings);
            const generator = runAgentLoop({
                provider: activeProvider,
                providerConfig: activeProviderConfig,
                model: activeModel,
                messages: [...session.messages],
                flags: session.flags,
                lastUsageTokens: session.lastPromptTokens,
                contextLength: resolvedModel.contextLength ?? session.contextLength,
                compactionStrategy: resolvedSettings.compactionStrategy,
                compactionThreshold: resolvedSettings.compactionThreshold,
                compactionBudget: resolvedSettings.compactionBudget,
                autoCompact: resolvedSettings.autoCompact,
                contextWindow: resolvedSettings.contextWindow,
                maxSteps: effectiveMaxSteps,
                tools: effectiveTools,
                signal: turnController.signal,
                agentMode: liveMode,
                thinking: activeThinking,
                reasoningEffort: activeEffort,
                dispatchContext: {
                    agentId: "main",
                    agentRole: "main",
                    sessionId: session.id,
                    messages: session.messages,
                    ...(requestUserInput ? { requestUserInput } : {}),
                    runtimeOverrides: this.getRuntimeOverrides(
                        requestToolConfirmation,
                        turnOptions,
                        requestUserInput
                    ),
                },
                requestToolConfirmation,
                requestUserInput,
            });

            for await (const event of generator) {
                if (turnController.signal.aborted) {
                    status = "aborted";
                    break;
                }

                this.options.onEvent?.(event);
                turnOptions?.onEvent?.(event);

                switch (event.type) {
                    case "chunk": {
                        if (event.message.content) {
                            finalText = event.message.content;
                        }
                        if (event.message.thinking) {
                            finalThinking = event.message.thinking;
                        }
                        break;
                    }
                    case "usage": {
                        const promptTokens = Number(event.usage.prompt_tokens) || 0;
                        const completionTokens = Number(event.usage.completion_tokens) || 0;
                        const cachedTokens = Number(event.usage.cached_tokens) || 0;
                        const totalTokens =
                            event.usage.total_tokens !== undefined
                                ? Number(event.usage.total_tokens) || 0
                                : promptTokens + completionTokens;
                        const uncachedInput = Math.max(0, promptTokens - cachedTokens);

                        usageData = {
                            prompt_tokens: (usageData?.prompt_tokens ?? 0) + promptTokens,
                            completion_tokens: (usageData?.completion_tokens ?? 0) + completionTokens,
                            total_tokens: (usageData?.total_tokens ?? 0) + totalTokens,
                            cached_tokens: (usageData?.cached_tokens ?? 0) + cachedTokens,
                        };

                        session = this.updateCurrentSession(prev => ({
                            ...prev,
                            tokensIn: (prev.tokensIn || 0) + uncachedInput,
                            tokensOut: (prev.tokensOut || 0) + completionTokens,
                            tokensCache: (prev.tokensCache || 0) + cachedTokens,
                            lastPromptTokens: promptTokens + completionTokens,
                        }));
                        break;
                    }
                    case "flag": {
                        session = this.updateCurrentSession(prev => {
                            const existing = prev.flags || [];
                            const isDuplicate = existing.some(
                                f =>
                                    (f.subtype === event.flag.subtype &&
                                        f.messageIndex === event.flag.messageIndex &&
                                        f.timestamp === event.flag.timestamp) ||
                                    (f.subtype === "compaction" &&
                                        event.flag.subtype === "compaction" &&
                                        f.messageIndex === event.flag.messageIndex)
                            );
                            if (isDuplicate) return prev;
                            return {
                                ...prev,
                                flags: [...existing, event.flag],
                                ...(event.flag.subtype === "compaction" && event.flag.tokens != null
                                    ? { lastPromptTokens: event.flag.tokens }
                                    : {}),
                                updatedAt: new Date().toISOString(),
                            };
                        });
                        break;
                    }
                    case "tool_start": {
                        break;
                    }
                    case "tool_complete": {
                        const args = event.args ?? {};
                        const executed: ExecutedToolResult = {
                            ...(event.toolCallId ? { toolCallId: event.toolCallId } : {}),
                            toolName: event.toolName,
                            args,
                            result: event.result,
                            guardVerdict: event.result.metadata?.guardVerdict,
                        };
                        executedTools.push(executed);

                        if (event.result.metadata?.guardVerdict) {
                            const gv = event.result.metadata.guardVerdict;
                            const tier = gv.tier ?? event.result.metadata?.classifierTier;
                            const category = gv.category ?? event.result.metadata?.classifierCategory;
                            if (tier !== undefined || category !== undefined) {
                                const cmd = typeof args.command === "string" ? args.command : undefined;
                                const recordedVerdict: RecordedClassifierVerdict = {
                                    toolName: event.toolName,
                                    command: cmd,
                                    action: gv.action,
                                    tier,
                                    category,
                                    reason: gv.reason,
                                    probability: (gv as any).probability,
                                    verdict: gv,
                                };
                                this.recordedClassifierVerdicts.push(recordedVerdict);
                                turnClassifierVerdicts.push(recordedVerdict);
                            }
                        }
                        break;
                    }
                    case "history_update": {
                        session = this.updateCurrentSession(prev => ({
                            ...prev,
                            messages: [...event.messages],
                        }));
                        break;
                    }
                    case "done": {
                        session = this.updateCurrentSession(prev => ({
                            ...prev,
                            messages: [...event.messages],
                        }));
                        const turnSlice = event.messages.slice(startMessageIndex);
                        const lastAssistant = [...turnSlice]
                            .reverse()
                            .find(m => m.role === "assistant");
                        finalText = lastAssistant?.content ?? "";
                        finalThinking = lastAssistant?.thinking;
                        status = "completed";
                        break;
                    }
                    case "error": {
                        session = this.updateCurrentSession(prev => ({
                            ...prev,
                            messages: [...event.messages],
                        }));
                        status = "error";
                        errorText = event.error;
                        break;
                    }
                }
            }
        } catch (err: any) {
            if (err?.name === "AbortError" || turnController.signal.aborted) {
                status = "aborted";
            } else {
                status = "error";
                errorText = err?.message ?? String(err);
            }
        } finally {
            if (timeoutHandle !== undefined) {
                clearTimeout(timeoutHandle);
            }
            if (turnOptions?.signal) {
                turnOptions.signal.removeEventListener("abort", abortListener);
            }
            if (this.activeTurnController === turnController) {
                this.activeTurnController = null;
            }

            if (hadAutoOverride || hadSkipOverride || hadModeOverride) {
                session = this.updateCurrentSession(prev => {
                    const nextSettings = { ...prev.settings };
                    if (hadAutoOverride) {
                        if (prevAutoAcceptEdits === undefined) {
                            delete nextSettings.autoAcceptEdits;
                        } else {
                            nextSettings.autoAcceptEdits = prevAutoAcceptEdits;
                        }
                    }
                    if (hadSkipOverride) {
                        if (prevSkipPermissions === undefined) {
                            delete nextSettings.skipPermissions;
                        } else {
                            nextSettings.skipPermissions = prevSkipPermissions;
                        }
                    }
                    const nextMode =
                        hadModeOverride && prev.agentMode === appliedTurnMode
                            ? prevAgentMode
                            : prev.agentMode;
                    return {
                        ...prev,
                        agentMode: nextMode,
                        settings: nextSettings,
                        updatedAt: new Date().toISOString(),
                    };
                });
            } else {
                session = this.updateCurrentSession(prev => ({
                    ...prev,
                    updatedAt: new Date().toISOString(),
                }));
            }

            if (timedOut) {
                status = "error";
                errorText = `Headless run timed out after ${effectiveTimeoutMs}ms`;
            } else if (turnController.signal.aborted) {
                status = "aborted";
            }

            if (!this.disposed && this.shouldWriteSession()) {
                await saveSession(session, getSessionPath(session.id), { immediate: true });
            }
        }

        const turnMessages = session.messages.slice(startMessageIndex);
        const turnToolCalls: ToolCall[] = turnMessages.flatMap(m =>
            m.role === "assistant" && m.tool_calls ? m.tool_calls : []
        );

        return {
            sessionId: session.id,
            status,
            prompt,
            finalText,
            finalThinking,
            messages: [...session.messages],
            turnMessages,
            toolCalls: turnToolCalls,
            toolResults: executedTools,
            confirmations: turnConfirmations,
            userQuestions: turnUserQuestions,
            classifierVerdicts: turnClassifierVerdicts,
            usage: usageData,
            error: errorText,
        };
    }

    /**
     * Executes multiple conversational turns sequentially.
     */
    public async runConversation(
        prompts: string[],
        optionsPerTurn?: Partial<HeadlessRunnerOptions>[]
    ): Promise<HeadlessRunResult[]> {
        const results: HeadlessRunResult[] = [];
        for (let i = 0; i < prompts.length; i++) {
            const prompt = prompts[i]!;
            const opts = optionsPerTurn?.[i];
            const result = await this.run(prompt, opts);
            results.push(result);
            if (result.status === "aborted" || result.status === "error") {
                break;
            }
        }
        return results;
    }

    private createConfirmationCallback(
        turnOptions?: Partial<HeadlessRunnerOptions>,
        turnConfirmationsCollector?: RecordedConfirmation[]
    ): ConfirmationCallback {
        return async (
            toolName: string,
            args: Record<string, any>,
            preview: ToolPreview,
            verdict?: Extract<GuardVerdict, { action: "confirm" }>,
            signal?: AbortSignal
        ): Promise<boolean> => {
            if (signal?.aborted || this.disposed) {
                return false;
            }

            if (this.isSkipPermissions()) {
                return true;
            }

            const session = this.getSession();
            const isAutoMode = getResolvedSettings(session.settings).autoAcceptEdits;
            const isForced = verdict?.forceConfirm === true;

            const context: HeadlessConfirmationContext = {
                toolName,
                args,
                preview,
                verdict,
                targetDir: verdict?.targetDir,
                approvalChoice: verdict?.approvalChoice,
                approvalRules: verdict?.approvalRules,
                tier: verdict?.tier,
                category: verdict?.category,
                reason: verdict?.reason,
                isForced,
                isAutoMode,
                signal,
            };

            const handler = turnOptions?.onConfirm ?? this.options.onConfirm ?? "reject-all";
            let decision: HeadlessConfirmationDecision = "reject";

            if (handler === "approve-all") {
                decision = "approve";
            } else if (handler === "reject-all") {
                decision = "reject";
            } else if (typeof handler === "function") {
                decision = await handler(context);
            }

            if (signal?.aborted || this.disposed) {
                return false;
            }

            const approved =
                decision === true ||
                decision === "approve" ||
                decision === "allow_dir" ||
                decision === "allow_always";

            // Apply side effects if approved with scope expansion
            if (decision === "allow_dir" && context.targetDir) {
                this.addAllowedDir(context.targetDir);
            } else if (
                decision === "allow_always" &&
                context.approvalRules &&
                context.approvalRules.length > 0
            ) {
                this.addShellApprovalRules(context.approvalRules);
            }

            const recorded: RecordedConfirmation = {
                timestamp: new Date().toISOString(),
                toolName,
                args,
                decision,
                approved,
                targetDir: verdict?.targetDir,
                approvalChoice: verdict?.approvalChoice,
                approvalRules: verdict?.approvalRules,
                tier: verdict?.tier,
                category: verdict?.category,
                reason: verdict?.reason,
                verdict,
            };

            this.recordedConfirmations.push(recorded);
            turnConfirmationsCollector?.push(recorded);
            this.options.onConfirmation?.(recorded);
            turnOptions?.onConfirmation?.(recorded);

            return approved;
        };
    }

    private createAskUserCallback(
        turnOptions?: Partial<HeadlessRunnerOptions>,
        turnQuestionsCollector?: RecordedUserQuestion[]
    ): AskUserCallback | undefined {
        const handler = turnOptions?.onAskUser ?? this.options.onAskUser;
        if (handler === undefined) {
            return undefined;
        }

        return async (
            request: AskUserRequest,
            signal?: AbortSignal
        ): Promise<AskUserResponse> => {
            if (signal?.aborted || this.disposed) {
                return { status: "cancelled", reason: "Aborted" };
            }

            const response: AskUserResponse =
                handler === "cancel"
                    ? { status: "cancelled", reason: "Non-interactive headless mode" }
                    : await handler(request, signal);

            if (signal?.aborted || this.disposed) {
                return { status: "cancelled", reason: "Aborted" };
            }

            const recorded: RecordedUserQuestion = {
                timestamp: new Date().toISOString(),
                request,
                response,
            };

            this.recordedUserQuestions.push(recorded);
            turnQuestionsCollector?.push(recorded);
            this.options.onUserQuestion?.(recorded);
            turnOptions?.onUserQuestion?.(recorded);

            return response;
        };
    }
}

/**
 * Factory helper to construct a new HeadlessRunner.
 */
export function createHeadlessRunner(options?: HeadlessRunnerOptions): HeadlessRunner {
    return new HeadlessRunner(options);
}
