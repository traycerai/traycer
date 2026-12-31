/**
 * The host keeps the PTY and rolling scrollback in memory. Renderers attach
 * via terminal.subscribe. Sessions have no cloud or Y.Doc projection.
 * Keep this browser-safe. Import only Zod and protocol modules.
 */
import { z } from "zod";
import { tuiHarnessIdSchema } from "@traycer/protocol/host/agent/shared";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";

export const terminalSessionStatusSchema = lazySchema(() =>
  z.enum(["running", "exited"]),
);
export type TerminalSessionStatus = z.infer<typeof terminalSessionStatusSchema>;

export const terminalSessionKindSchema = lazySchema(() =>
  z.enum(["terminal", "terminal-agent"]),
);
export type TerminalSessionKind = z.infer<typeof terminalSessionKindSchema>;

// Why a session's PTY ended. `process-exit` is the process ending on its
// own; `killed` is an explicit kill (user close, stop, binding restart);
// `reaped` is the host's idle-reap of an unwatched `terminal-agent` -
// clients treat a reaped exit as lifecycle (revive silently), never as a
// crash to report.
export const terminalSessionExitReasonSchema = lazySchema(() =>
  z.enum(["process-exit", "killed", "reaped"]),
);
export type TerminalSessionExitReason = z.infer<
  typeof terminalSessionExitReasonSchema
>;

// Use a discriminated scope for epic and independent (epic-less landing)
// sessions so new scopes remain distinguishable. Replacing epicId breaks unary
// minor compatibility and requires major 2.
export const terminalScopeSchema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("epic"), epicId: z.string() }),
    z.object({ kind: z.literal("independent") }),
  ]),
);
export type TerminalScope = z.infer<typeof terminalScopeSchema>;

// Keep epicId frozen for create/list 1.0 and subscribe 1.0–1.3.
export const terminalSessionInfoSchema = lazySchema(() =>
  z.object({
    sessionId: z.string(),
    epicId: z.string(),
    sessionKind: terminalSessionKindSchema,
    cwd: z.string(),
    shellCommand: z.string(),
    shellArgs: z.array(z.string()),
    cols: z.number().int().positive(),
    rows: z.number().int().positive(),
    status: terminalSessionStatusSchema,
    exitCode: z.number().int().nullable(),
    // `null` while running; set alongside `exitCode` when the session exits.
    // Optional so payloads from hosts predating the field still parse -
    // absent is equivalent to `process-exit` (the only pre-field behavior a
    // client could assume).
    exitReason: terminalSessionExitReasonSchema.nullable().optional(),
    createdAt: z.number(),
    // User-supplied display title. `null` means "use the default derived
    // label (basename of cwd / shellCommand)". Lifetime is the session's -
    // PTYs don't survive host restarts, so neither does the title.
    title: z.string().nullable(),
    // Host-observed foreground process name for the PTY. `null` means the
    // terminal is idle or the host cannot determine a foreground process.
    // Optional so clients remain compatible with already-shipped hosts.
    activeProcessName: z.string().nullable().optional(),
  }),
);
export type TerminalSessionInfo = z.infer<typeof terminalSessionInfoSchema>;

// Unary create/list 2.0 and subscribe 1.4 use scope in place of epicId.
export const canonicalTerminalSessionInfoSchema = lazySchema(() =>
  z.object({
    sessionId: z.string(),
    scope: terminalScopeSchema,
    sessionKind: terminalSessionKindSchema,
    cwd: z.string(),
    shellCommand: z.string(),
    shellArgs: z.array(z.string()),
    cols: z.number().int().positive(),
    rows: z.number().int().positive(),
    status: terminalSessionStatusSchema,
    exitCode: z.number().int().nullable(),
    exitReason: terminalSessionExitReasonSchema.nullable().optional(),
    createdAt: z.number(),
    title: z.string().nullable(),
    activeProcessName: z.string().nullable().optional(),
  }),
);
export type CanonicalTerminalSessionInfo = z.infer<
  typeof canonicalTerminalSessionInfoSchema
>;

// Keep launch cwd immutable. Initialize currentCwd from it until the shell
// reports a supported OSC update. Empty means unavailable for compatibility.
// Keep list 2.0–2.1, create 2.0 and subscribe 1.4 on the frozen base schema.
export const canonicalTerminalSessionInfoWithCurrentCwdSchema = lazySchema(() =>
  canonicalTerminalSessionInfoSchema.extend({
    currentCwd: z.string(),
  }),
);
export type CanonicalTerminalSessionInfoWithCurrentCwd = z.infer<
  typeof canonicalTerminalSessionInfoWithCurrentCwdSchema
>;

// From list 2.3 use the actual source of each row, never title, cwd or kind.
// Registry rows shadow persistent plain terminals. Manager sessions include
// setup and provider login. Keep 2.2 frozen.
export const terminalLifecycleOwnerSchema = lazySchema(() =>
  z.enum(["registry", "manager"]),
);
export type TerminalLifecycleOwner = z.infer<
  typeof terminalLifecycleOwnerSchema
>;

export const canonicalTerminalSessionInfoWithLifecycleOwnerSchema = lazySchema(
  () =>
    canonicalTerminalSessionInfoWithCurrentCwdSchema.extend({
      lifecycleOwner: terminalLifecycleOwnerSchema,
    }),
);
export type CanonicalTerminalSessionInfoWithLifecycleOwner = z.infer<
  typeof canonicalTerminalSessionInfoWithLifecycleOwnerSchema
>;

// `terminal.create@1.0` - spawns a new PTY-backed session for the given epic.
// `sessionKind` distinguishes user terminal tabs from terminal-agent backing
// PTYs so UI surfaces can list only the sessions they own. `cwd` is the
// renderer-selected working directory; `shellCommand` and `shellArgs` remain
// nullable so interactive terminals can use the host's configured shell.
// `desiredSessionId` is the renderer-authoritative id (typically the canvas
// node id), kept stable across reconnect attempts within one tile lifetime.
export const createTerminalRequestSchema = lazySchema(() =>
  z.object({
    epicId: z.string(),
    sessionKind: terminalSessionKindSchema,
    // Present for terminal-agent sessions so the host can apply
    // harness-specific activity semantics. Plain terminal tabs pass null.
    tuiHarnessId: tuiHarnessIdSchema.nullable().default(null),
    cwd: z.string().min(1),
    shellCommand: z.string().nullable(),
    shellArgs: z.array(z.string()).nullable(),
    cols: z.number().int().positive(),
    rows: z.number().int().positive(),
    desiredSessionId: z.string(),
    // Worktree paths the launching caller is committing the PTY to using for
    // its lifetime. Forwarded verbatim to the host-side active-run busy
    // registry so a multi-repo terminal-agent launch can hold the busy mark
    // for every bound worktree path, not just `cwd`. Plain `terminal` shells
    // (and terminal-agent launches with no worktree binding) pass an empty
    // array.
    worktreeBusyPaths: z.array(z.string()),
  }),
);
export type CreateTerminalRequest = z.infer<typeof createTerminalRequestSchema>;

export const createTerminalResponseSchema = lazySchema(() =>
  z.object({
    session: terminalSessionInfoSchema,
  }),
);
export type CreateTerminalResponse = z.infer<
  typeof createTerminalResponseSchema
>;

// Create 2.0 carries scope on both request and response.
export const createTerminalRequestSchemaV20 = lazySchema(() =>
  z.object({
    scope: terminalScopeSchema,
    sessionKind: terminalSessionKindSchema,
    tuiHarnessId: tuiHarnessIdSchema.nullable().default(null),
    cwd: z.string().min(1),
    shellCommand: z.string().nullable(),
    shellArgs: z.array(z.string()).nullable(),
    cols: z.number().int().positive(),
    rows: z.number().int().positive(),
    desiredSessionId: z.string(),
    worktreeBusyPaths: z.array(z.string()),
  }),
);
export type CreateTerminalRequestV20 = z.infer<
  typeof createTerminalRequestSchemaV20
>;

export const createTerminalResponseSchemaV20 = lazySchema(() =>
  z.object({
    session: canonicalTerminalSessionInfoSchema,
  }),
);
export type CreateTerminalResponseV20 = z.infer<
  typeof createTerminalResponseSchemaV20
>;

// At startup no viewer may be attached and snapshots omit queries. Answer TUI
// OSC 10/11 from the spawning client's theme. Other viewers may use a
// different theme and rely on minimumContrastRatio for readability.
// Allow only six hex digits after # because the host interpolates these colors
// into PTY escape sequences.
export const terminalThemeHintColorSchema = lazySchema(() =>
  z.string().regex(/^#[0-9a-fA-F]{6}$/),
);
export const terminalThemeHintSchema = lazySchema(() =>
  z.object({
    appearance: z.enum(["light", "dark"]),
    foreground: terminalThemeHintColorSchema,
    background: terminalThemeHintColorSchema,
  }),
);
export type TerminalThemeHint = z.infer<typeof terminalThemeHintSchema>;

// Create 2.1 defaults to null for 2.0 callers. Without a theme the host uses a
// fixed dark answer, matching a TUI query timeout.
export const createTerminalRequestSchemaV21 = lazySchema(() =>
  createTerminalRequestSchemaV20.extend({
    themeHint: terminalThemeHintSchema.nullable().default(null),
  }),
);
export type CreateTerminalRequestV21 = z.infer<
  typeof createTerminalRequestSchemaV21
>;

// `terminal.kill@1.0` - terminates a session and evicts it from the host's
// in-memory map. Returns `killed: false` only if the session was already
// missing or had completed its grace period.
export const killTerminalRequestSchema = lazySchema(() =>
  z.object({
    sessionId: z.string(),
  }),
);
export type KillTerminalRequest = z.infer<typeof killTerminalRequestSchema>;

export const killTerminalResponseSchema = lazySchema(() =>
  z.object({
    killed: z.boolean(),
  }),
);
export type KillTerminalResponse = z.infer<typeof killTerminalResponseSchema>;

// `terminal.list@1.0` - lists sessions the host currently knows about for
// the given epic, including ones in the post-exit grace window (so the
// renderer can show "Process exited (code N) - Restart" instead of silently
// reattaching to a fresh shell).
export const listTerminalsRequestSchema = lazySchema(() =>
  z.object({
    epicId: z.string(),
  }),
);
export type ListTerminalsRequest = z.infer<typeof listTerminalsRequestSchema>;

export const listTerminalsResponseSchema = lazySchema(() =>
  z.object({
    sessions: z.array(terminalSessionInfoSchema),
  }),
);
export type ListTerminalsResponse = z.infer<typeof listTerminalsResponseSchema>;

// List 2.0 accepts independent scope to list landing sessions.
export const listTerminalsRequestSchemaV20 = lazySchema(() =>
  z.object({
    scope: terminalScopeSchema,
  }),
);
export type ListTerminalsRequestV20 = z.infer<
  typeof listTerminalsRequestSchemaV20
>;

export const listTerminalsResponseSchemaV20 = lazySchema(() =>
  z.object({
    sessions: z.array(canonicalTerminalSessionInfoSchema),
  }),
);
export type ListTerminalsResponseV20 = z.infer<
  typeof listTerminalsResponseSchemaV20
>;

// List 2.1 reports the host process account's home. Upgrade 2.0 with null
// because only the host can supply it authoritatively.
export const listTerminalsResponseSchemaV21 = lazySchema(() =>
  z.object({
    sessions: z.array(canonicalTerminalSessionInfoSchema),
    homeCwd: z.string().min(1).nullable(),
  }),
);
export type ListTerminalsResponseV21 = z.infer<
  typeof listTerminalsResponseSchemaV21
>;

// Upgrade list 2.1 to 2.2 using launch cwd for currentCwd, even if empty.
export const listTerminalsResponseSchemaV22 = lazySchema(() =>
  z.object({
    sessions: z.array(canonicalTerminalSessionInfoWithCurrentCwdSchema),
    homeCwd: z.string().min(1).nullable(),
  }),
);
export type ListTerminalsResponseV22 = z.infer<
  typeof listTerminalsResponseSchemaV22
>;

// Upgrade list 2.2 to 2.3 with registry so clients treat unknown origin as a
// durable shadow and avoid promoting it. After explicit legacy negotiation,
// use the full list and ignore lifecycleOwner.
export const listTerminalsResponseSchemaV23 = lazySchema(() =>
  z.object({
    sessions: z.array(canonicalTerminalSessionInfoWithLifecycleOwnerSchema),
    homeCwd: z.string().min(1).nullable(),
  }),
);
export type ListTerminalsResponseV23 = z.infer<
  typeof listTerminalsResponseSchemaV23
>;

// terminal.readOutput returns a local file path for agents because scrollback
// can exceed RPC budgets. Read it immediately. Each call rewrites the header,
// scrollback and current screen from live emulator state.
// Only plain terminals in the requested epic are readable, even for the same
// owner. Use agent.getTranscript for terminal-agent conversations.
export const readTerminalOutputRequestSchema = lazySchema(() =>
  z.object({
    epicId: z.string(),
    // An unambiguous session-id prefix of at least 4 characters is accepted,
    // matching the abbreviation rule the agent-facing id surfaces share.
    sessionId: z.string().min(1),
  }),
);
export type ReadTerminalOutputRequest = z.infer<
  typeof readTerminalOutputRequestSchema
>;

export const readTerminalOutputResponseSchema = lazySchema(() =>
  z.object({
    path: z.string().min(1),
  }),
);
export type ReadTerminalOutputResponse = z.infer<
  typeof readTerminalOutputResponseSchema
>;

// `terminal.rename@1.0` - overrides the session's display title. New hosts may
// durably persist it for registry-owned plain terminals; manager-owned legacy
// sessions retain the released in-memory lifetime. The wire schema and
// `updated` response semantics remain frozen.
export const renameTerminalRequestSchema = lazySchema(() =>
  z.object({
    sessionId: z.string(),
    title: z.string(),
  }),
);
export type RenameTerminalRequest = z.infer<typeof renameTerminalRequestSchema>;

export const renameTerminalResponseSchema = lazySchema(() =>
  z.object({
    updated: z.boolean(),
  }),
);
export type RenameTerminalResponse = z.infer<
  typeof renameTerminalResponseSchema
>;
