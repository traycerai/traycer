import { z } from "zod";
import { commonRecordRegistry } from "@traycer/protocol/common/registry";
import {
  DEFAULT_AGENT_MODE,
  agentModeSchema,
  type AgentMode,
} from "@traycer/protocol/common/schemas";
import { getRecordSchema } from "@traycer/protocol/framework/index";
import {
  agentSessionLastExitSchema,
  agentSessionStateSchema,
} from "@traycer/protocol/host/agent-session-state";
import {
  chatRoutingSchema,
  permissionModeSchema,
} from "@traycer/protocol/persistence/epic/foundation";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";
import { lastKnownConnectivitySchema } from "@traycer/protocol/host/last-known-connectivity";

export { DEFAULT_AGENT_MODE, agentModeSchema, type AgentMode };

// ─── Harness identity ─────────────────────────────────────────────────────
//
// A "harness" is a coding-agent CLI that Traycer drives - Claude Code, Codex
// CLI, OpenCode, etc. The same vendor is addressed by both surfaces:
//
//   - **GUI** agents render in a chat tab. The host drives the harness via
//     SDK / JSON-RPC and streams `RuntimeEvent` chunks back over the chat
//     subscription.
//   - **TUI** agents render in a real terminal tab. The host's job is to
//     prepare a launch (working dir, additional dirs, harness session id,
//     shell command/argv); the CLI itself runs interactively in the user's
//     PTY.
//
// `harnessIdSchema` is the canonical vendor enum used by adapter registries,
// persistence, and cross-surface RPCs (`agent.create` / `agent.list` /
// `agent.sendMessage` / `agent.getTranscript`). The narrower `guiHarnessIdSchema`
// and `tuiHarnessIdSchema` are derived via `.extract()` so adding a vendor
// to one surface without first adding it to the canonical list is a compile
// error. Subtyping flows: `GuiHarnessId extends HarnessId` and
// `TuiHarnessId extends HarnessId` are both true at the type level, so a
// surface-narrow value passes everywhere a `HarnessId` is expected.
//
// Cursor is GUI-only in the product today: the GUI chat tab drives the
// `@cursor/sdk` agent runtime in local mode. It is listed in `harnessIdSchema`
// and `guiHarnessIdSchema`, and it stays in `tuiHarnessIdSchema` as a RESERVED
// compatibility value only - a stable reserved id so existing persisted Cursor
// Terminal-interface records keep parsing - NOT because a Cursor Terminal
// launch path exists. There is none today: the host
// adapter does not implement the TUI surface.
export const harnessIdSchema = getRecordSchema(
  commonRecordRegistry,
  "harness-id",
  "latest",
);
export type HarnessId = z.infer<typeof harnessIdSchema>;

export const guiHarnessIdSchema = lazySchema(() =>
  harnessIdSchema.extract([
    "claude",
    "codex",
    "opencode",
    "traycer",
    "cursor",
    "grok",
    "qwen",
    "kiro",
    "droid",
    "kimi",
    "copilot",
    "kilocode",
    "openrouter",
    "amp",
    "devin",
    "pi",
    "hermes",
    "omp",
    "huggingface",
    "reasonix",
    "antigravity",
    "commandcode",
  ]),
);
export type GuiHarnessId = z.infer<typeof guiHarnessIdSchema>;

/**
 * Frozen harness id set as the released `chat.subscribe@1.0–1.6` lines shipped
 * it - i.e. everything before Reasonix, which first rides `1.7`. (`1.6` looked
 * unreleased and is not: the committed released-baseline surface advertises it
 * with exactly these nineteen ids.) Bound by the wire-freeze copies of every released server-frame schema
 * that carries a harness id (runtime session/plan events, the active turn); a
 * newer host must not project an id an installed older client's strict enum
 * cannot decode.
 *
 * Deliberately NOT aliased to `guiHarnessIdSchemaV70`, even though the two sets
 * coincide today: that one pins the `agent.*` RPC **major/minor** axis, this one
 * pins the `chat.subscribe` **minor** axis. They are independent, and a future
 * harness admitted to one line but frozen off the other would silently break
 * whichever schema borrowed the wrong copy. Do NOT add new harnesses here.
 */
export const guiHarnessIdSchemaPreReasonix = lazySchema(() =>
  harnessIdSchema.extract([
    "claude",
    "codex",
    "opencode",
    "traycer",
    "cursor",
    "grok",
    "qwen",
    "kiro",
    "droid",
    "kimi",
    "copilot",
    "kilocode",
    "openrouter",
    "amp",
    "devin",
    "pi",
    "hermes",
    "omp",
    "huggingface",
  ]),
);
export type GuiHarnessIdPreReasonix = z.infer<
  typeof guiHarnessIdSchemaPreReasonix
>;

/**
 * Frozen harness id set as shipped in protocol v1.0. Used only by the frozen
 * v1.0 response schema of `agent.gui.listHarnesses` so a v1.0 client (which
 * predates the ACP GUI harnesses) negotiates a wire that can never carry them;
 * the v2.0 line adds them and a v2→v1 downgrade bridge filters them for v1.0
 * callers. Do NOT add new harnesses here - extend the latest
 * `guiHarnessIdSchema` and use the existing v2 bridge instead.
 */
export const guiHarnessIdSchemaV10 = lazySchema(() =>
  harnessIdSchema.extract(["claude", "codex", "opencode", "traycer", "cursor"]),
);
export type GuiHarnessIdV10 = z.infer<typeof guiHarnessIdSchemaV10>;

/**
 * Frozen harness id set as shipped in protocol v2.0 (before Amp). Used only by
 * the frozen v2.0 response schema of `agent.gui.listHarnesses` so an already-
 * shipped v2.0 client (which predates Amp) negotiates a wire that can never
 * carry it. Do NOT add new harnesses here - extend the latest
 * `guiHarnessIdSchema` and use the existing version bridges instead.
 */
export const guiHarnessIdSchemaV20 = lazySchema(() =>
  harnessIdSchema.extract([
    "claude",
    "codex",
    "opencode",
    "traycer",
    "cursor",
    "grok",
    "qwen",
    "kiro",
    "droid",
    "kimi",
    "copilot",
    "kilocode",
    "openrouter",
  ]),
);
export type GuiHarnessIdV20 = z.infer<typeof guiHarnessIdSchemaV20>;

/**
 * Frozen harness id set as shipped in protocol v3.0 (with Amp, before Devin/Pi).
 * Used only by the frozen v3.0 response schema of `agent.gui.listHarnesses` so
 * already-shipped v3.0 clients never receive post-v3.0 ids. Do NOT add new
 * harnesses here - extend the latest `guiHarnessIdSchema` and use the
 * existing version bridges instead.
 */
export const guiHarnessIdSchemaV30 = lazySchema(() =>
  harnessIdSchema.extract([
    "claude",
    "codex",
    "opencode",
    "traycer",
    "cursor",
    "grok",
    "qwen",
    "kiro",
    "droid",
    "kimi",
    "copilot",
    "kilocode",
    "openrouter",
    "amp",
  ]),
);
export type GuiHarnessIdV30 = z.infer<typeof guiHarnessIdSchemaV30>;

/**
 * Frozen harness id set as shipped in protocol v4.0 (with Devin/Pi, before
 * Hermes/omp). Used only by the frozen v4.0 response schema of
 * `agent.gui.listHarnesses` so already-shipped v4.0 clients never receive
 * post-v4.0 ids. Do NOT add new harnesses here - extend the latest
 * `guiHarnessIdSchema` and use the existing bridges instead.
 */
export const guiHarnessIdSchemaV40 = lazySchema(() =>
  harnessIdSchema.extract([
    "claude",
    "codex",
    "opencode",
    "traycer",
    "cursor",
    "grok",
    "qwen",
    "kiro",
    "droid",
    "kimi",
    "copilot",
    "kilocode",
    "openrouter",
    "amp",
    "devin",
    "pi",
  ]),
);
export type GuiHarnessIdV40 = z.infer<typeof guiHarnessIdSchemaV40>;

/**
 * Frozen harness id set as shipped in protocol v5.0 (with Hermes, before omp).
 *
 * This line IS released - `cli-v1.1.8` (tagged 2026-07-25) shipped v5.0, so a
 * client in the field strict-decodes exactly these 17 ids. omp therefore could
 * not join v5.0 and opened v6.0 instead, with v6→v5 … v6→v1 bridges that drop
 * post-v5.0 ids. Do NOT add new harnesses here - extend the latest
 * `guiHarnessIdSchema` and use the existing v6 bridge instead.
 */
export const guiHarnessIdSchemaV50 = lazySchema(() =>
  harnessIdSchema.extract([
    "claude",
    "codex",
    "opencode",
    "traycer",
    "cursor",
    "grok",
    "qwen",
    "kiro",
    "droid",
    "kimi",
    "copilot",
    "kilocode",
    "openrouter",
    "amp",
    "devin",
    "pi",
    "hermes",
  ]),
);
export type GuiHarnessIdV50 = z.infer<typeof guiHarnessIdSchemaV50>;

/**
 * Frozen harness id set as shipped in protocol v6.0 (with omp, before
 * Hugging Face).
 *
 * This line IS released - `cli-v1.1.9` (tagged 2026-07-29) shipped v6.0, so a
 * client in the field strict-decodes exactly these 18 ids. `huggingface`
 * therefore could not join v6.0 and opened v7.0 instead, with v7→v6 … v7→v1
 * bridges that drop post-v6.0 ids. Do NOT add new harnesses here - extend the
 * latest `guiHarnessIdSchema` and use the existing v7 bridge instead.
 */
export const guiHarnessIdSchemaV60 = lazySchema(() =>
  harnessIdSchema.extract([
    "claude",
    "codex",
    "opencode",
    "traycer",
    "cursor",
    "grok",
    "qwen",
    "kiro",
    "droid",
    "kimi",
    "copilot",
    "kilocode",
    "openrouter",
    "amp",
    "devin",
    "pi",
    "hermes",
    "omp",
  ]),
);
export type GuiHarnessIdV60 = z.infer<typeof guiHarnessIdSchemaV60>;

/**
 * Frozen harness id set as shipped in protocol v7.0 (with Hugging Face).
 *
 * Taken when v7.1 opened for the catalog row's `authStatus`: v7.0 stops being
 * the head line there, so it can no longer track the live enum. Identical to
 * `guiHarnessIdSchema` at
 * the freeze cut - the freeze pins the SET, so a future harness cannot widen a
 * line v1.2.0-rc.1 peers already negotiate. Do NOT add new harnesses here -
 * extend the latest `guiHarnessIdSchema`; a v8.0 bridge drops post-v7.0 ids
 * for older callers.
 */
export const guiHarnessIdSchemaV70 = lazySchema(() =>
  harnessIdSchema.extract([
    "claude",
    "codex",
    "opencode",
    "traycer",
    "cursor",
    "grok",
    "qwen",
    "kiro",
    "droid",
    "kimi",
    "copilot",
    "kilocode",
    "openrouter",
    "amp",
    "devin",
    "pi",
    "hermes",
    "omp",
    "huggingface",
  ]),
);
export type GuiHarnessIdV70 = z.infer<typeof guiHarnessIdSchemaV70>;

/**
 * Frozen harness id set as `cli-v1.3.0` / `host-v1.3.0` shipped v8.0 - i.e.
 * everything through Reasonix, before Antigravity.
 *
 * v7.0's docblock above hands v8.0 the job of tracking live growth, and that
 * was correct while v8.0 was UNRELEASED. 1.3.0 was then cut from a branch that
 * predates Antigravity, so the tag pinned v8.0 at these twenty ids while
 * `main` had already widened the live enum underneath it - the shipped line
 * and the live line disagreed with nothing in between to catch it until the
 * released-baseline gate resolved the new tag.
 *
 * Do NOT add new harnesses here - extend the latest `guiHarnessIdSchema`; the
 * head line's bridge drops post-v8.0 ids for older callers.
 */
export const guiHarnessIdSchemaV80 = lazySchema(() =>
  harnessIdSchema.extract([
    "claude",
    "codex",
    "opencode",
    "traycer",
    "cursor",
    "grok",
    "qwen",
    "kiro",
    "droid",
    "kimi",
    "copilot",
    "kilocode",
    "openrouter",
    "amp",
    "devin",
    "pi",
    "hermes",
    "omp",
    "huggingface",
    "reasonix",
  ]),
);
export type GuiHarnessIdV80 = z.infer<typeof guiHarnessIdSchemaV80>;

/**
 * Frozen harness id set as the `1.5.0` tags shipped major 9 - everything
 * through Antigravity, before Command Code.
 *
 * Major 9 was opened to carry what v8.0 froze off and bound the live enum, on
 * the reading that the head line is the unreleased one. `1.5.0` then shipped
 * every minor of it, so the next id would have widened three released lines
 * (`agent.gui.listHarnesses@9.0`-`@9.2`, `agent.list@9.0`/`@9.1`) and
 * `agent.configure@6.0` in place. Pinned here the moment the next id arrives,
 * which is one release later than the V80 note argues for.
 *
 * Do NOT add new harnesses here - extend the latest `guiHarnessIdSchema`; the
 * head line's bridge drops post-v9 ids for older callers.
 */
export const guiHarnessIdSchemaV90 = lazySchema(() =>
  harnessIdSchema.extract([
    "claude",
    "codex",
    "opencode",
    "traycer",
    "cursor",
    "grok",
    "qwen",
    "kiro",
    "droid",
    "kimi",
    "copilot",
    "kilocode",
    "openrouter",
    "amp",
    "devin",
    "pi",
    "hermes",
    "omp",
    "huggingface",
    "reasonix",
    "antigravity",
  ]),
);
export type GuiHarnessIdV90 = z.infer<typeof guiHarnessIdSchemaV90>;

export const tuiHarnessIdSchema = lazySchema(() =>
  harnessIdSchema.extract(["claude", "codex", "opencode", "cursor"]),
);
export type TuiHarnessId = z.infer<typeof tuiHarnessIdSchema>;

export type A2ACapabilityTarget = {
  readonly surface: "gui" | "tui";
  readonly harnessId: string | null;
};

/**
 * A2A participation is TWO capabilities, not one, because the host owns two
 * independent transports and they do not cover the same harnesses:
 *
 *   1. OUTBOUND TOOLS ({@link canUseA2ATools}) — the agent is handed the
 *      host-owned `traycer_a2a` catalog at launch, so it can create, send,
 *      inspect, and hold roles. Delivered over each provider's native MCP
 *      path (GUI turns, Claude/Codex terminal launches) or the loopback HTTP
 *      tool bridge (OpenCode).
 *   2. INBOUND DELIVERY ({@link canReceiveA2AMessages}) — something can WAKE
 *      the agent and hand it a message it never asked for. GUI agents get a
 *      turn injected. Terminal agents were retired in 2.0: a message to a
 *      Claude Code terminal agent waits in its durable inbox until the agent
 *      becomes a chat. No other terminal harness ever had an inbox.
 *
 * Conflating the two is what the split exists to prevent: gating tool access
 * on inbox capability starves Codex/OpenCode terminal agents of the shared
 * catalog, while gating delivery on tool access accepts durable inbox rows
 * that nothing will ever drain.
 *
 * Cursor is absent from both arms deliberately: `CursorAdapter` declares
 * `surfaces: ["gui"]` and implements no `ITuiHarnessAdapter`, so a Cursor
 * terminal agent cannot be launched at all, let alone handed a catalog.
 *
 * Note: neither predicate gates epic activity tracking — every agent
 * (including codex/opencode TUI) still contributes activity for the
 * YJS-warmth signal.
 */
export function canUseA2ATools(target: A2ACapabilityTarget): boolean {
  if (target.surface === "gui") return true;
  return (
    target.harnessId === "claude" ||
    target.harnessId === "codex" ||
    target.harnessId === "opencode"
  );
}

/**
 * Can this agent be the RECEIVER of an A2A message — i.e. is there a
 * transport that will wake it and hand the message over? See
 * {@link canUseA2ATools} for why this is a separate question.
 *
 * Use this for send/create-target admission and any
 * "can I message this agent" capability the client renders. A tool-capable
 * agent that fails this check can still send; it just cannot be sent to, so
 * it must never be promised a reply.
 */
export function canReceiveA2AMessages(target: A2ACapabilityTarget): boolean {
  if (target.surface === "gui") return true;
  return target.harnessId === "claude";
}

// ─── Shared A2A message-size gate ──────────────────────────────────────────
//
// One accepted message is either stored in full or the send is rejected
// before delivery/capture - truncation is never a recovery strategy. The
// ceiling is shared (not host-domain-private) so every surface that
// composes an A2A send body - today's host domain, and any future
// pre-flight client check - agrees on the exact same byte count.

/** Shared UTF-8 byte ceiling for a single A2A message body. */
export const A2A_MESSAGE_MAX_UTF8_BYTES = 16 * 1024 * 1024;

// Re-exported, not defined here: it moved to `utils/text/utf8` once the
// transcript skeleton needed the same count. It stays exported from THIS
// module because it is half of the size gate above - a caller checking a body
// against `A2A_MESSAGE_MAX_UTF8_BYTES` should not have to know the counter
// lives somewhere else.
export { utf8ByteLength } from "@traycer/protocol/utils/text/utf8";

// ─── Agent-to-agent unary surface (`agent.create` / `agent.list` /
// `agent.sendMessage` / `agent.getTranscript`) ─────────────────────────────
//
// Minimal unified abstraction over GUI agents (epic `chats` Y.Map) and TUI
// agents (epic `tuiAgents` Y.Map) for agent-to-agent traffic. User-facing
// chat sends keep using the streaming `chat.subscribe` surface - these RPCs
// are *only* the spawn / address / hand-off path that agents use to talk to
// each other.
//
// `surface` is required only on `agent.create` (no entity exists yet) and
// surfaces back as a per-row field in `agent.list`'s response so the
// renderer routes to the right UI. Other RPCs address the agent by id and
// resolve `surface` from storage; they do not carry it on the wire.

export const AGENT_FACING_HARNESS_IDS = [
  "claude",
  "codex",
  "opencode",
  "traycer",
  "cursor",
  "grok",
  "qwen",
  "kiro",
  "droid",
  "kimi",
  "copilot",
  "kilocode",
  "openrouter",
  "amp",
  "devin",
  "pi",
  "hermes",
  "omp",
  "huggingface",
  "reasonix",
  "antigravity",
  "commandcode",
] as const;

export const AGENT_FACING_HARNESS_ID_LIST = AGENT_FACING_HARNESS_IDS.join(", ");

export const agentFacingHarnessIdSchema = lazySchema(() =>
  harnessIdSchema.extract([...AGENT_FACING_HARNESS_IDS]),
);
export type AgentFacingHarnessId = z.infer<typeof agentFacingHarnessIdSchema>;

/**
 * A directory to bind to a created agent. Intent-level on purpose: the caller
 * supplies the runnable `path` (e.g. one returned by `worktree.createPaths`)
 * and, when that path is a worktree, the source `workspacePath` it belongs to.
 * The host derives the rest when it persists the binding:
 *  - mode (`local` vs `worktree`) from whether `path` differs from the resolved
 *    workspace path,
 *  - `repoIdentifier` from the workspace's git remote,
 *  - primacy from order (the first entry is the working directory).
 * This mirrors the CLI's `--cwd` / `--workspace-entry <src>=<run>` ergonomics.
 */
export const createAgentWorkspaceEntrySchema = lazySchema(() =>
  z.object({
    path: z.string(),
    // The source workspace `path` belongs to. Null (or omitted) means `path` IS
    // the workspace - an existing folder bound as-is, no worktree.
    workspacePath: z.string().nullable().default(null),
  }),
);
export type CreateAgentWorkspaceEntry = z.infer<
  typeof createAgentWorkspaceEntrySchema
>;

export const createAgentWorkspaceSchema = lazySchema(() =>
  z
    .object({
      entries: z.array(createAgentWorkspaceEntrySchema),
    })
    .nullable()
    .default(null),
);
export type CreateAgentWorkspace = z.infer<typeof createAgentWorkspaceSchema>;

/**
 * Reserved `profileId` value naming the provider's ambient CLI login (mirrors
 * the host's persisted `AMBIENT_PROFILE_ID` sentinel). Ambient is expressed
 * exclusively through `{ kind: "ambient" }` - a managed `{ kind: "profile" }`
 * arm must never carry this literal as its `profileId`, or the two arms could
 * claim the same identity through disagreeing shapes. Batch-2 review finding:
 * these contracts are unreleased, so the schema is hardened directly rather
 * than through a version bridge.
 */
export const AMBIENT_PROFILE_ID_SENTINEL = "ambient";

const managedProfileIdSchema = lazySchema(() =>
  z.string().refine((profileId) => profileId !== AMBIENT_PROFILE_ID_SENTINEL, {
    message:
      'profileId must not be the reserved "ambient" sentinel - use { kind: "ambient" } to select the ambient login.',
  }),
);

/**
 * Explicit selection of which provider profile (subscription) an agent
 * surface should use. Replaces the plain nullable `profileId` `agent.create@1.0`
 * carries, which cannot distinguish omission, an intentional ambient choice,
 * and legacy sender inheritance:
 *
 *   - `last_used` - resolve the caller's per-user/per-provider last-used
 *     profile (falling back to ambient when none exists). Only new
 *     tool/CLI callers that omit an explicit profile choice send this; it has
 *     no v1.0 equivalent, so it can never downgrade to `agent.create@1.0`
 *     (see `agentCreateDowngradeV20ToV10` in `contracts.ts`).
 *   - `ambient` - explicitly use the provider's ambient CLI login, distinct
 *     from `inherit_sender` below despite both resolving to the same runtime
 *     account: frozen v1.0's `profileId: null` already means sender
 *     inheritance for a same-surface/same-harness child, so an explicit
 *     `ambient` choice has no v1.0-representable wire value and, like
 *     `last_used`, can never downgrade to `agent.create@1.0` (batch-1 review
 *     correction - see `agentCreateDowngradeV20ToV10`).
 *   - `profile` - pin to a specific managed profile by id.
 *   - `inherit_sender` - version-bridge-only arm: what a v1.0 caller's
 *     `profileId: null` upgrades to (inherit the sender agent's profile).
 *     Never offered by new discovery, rate-limit, configuration, tool, or
 *     CLI contracts - see the A2A profile-awareness ticket's guardrails.
 */
export const profileSelectionSchema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("last_used") }),
    z.object({ kind: z.literal("ambient") }),
    z.object({ kind: z.literal("profile"), profileId: managedProfileIdSchema }),
    z.object({ kind: z.literal("inherit_sender") }),
  ]),
);
export type ProfileSelection = z.infer<typeof profileSelectionSchema>;

/**
 * The subset of `ProfileSelection` that names a concrete, resolvable profile
 * right now - excludes `last_used` (a preference lookup, not a selection)
 * and `inherit_sender` (compatibility-only). Used by every new agent-facing
 * profile surface: discovery's effective-selection field, detailed rate-limit
 * reads, and `agent.configure` (see `agent/profiles.ts`).
 */
export const concreteProfileSelectionSchema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("ambient") }),
    z.object({ kind: z.literal("profile"), profileId: managedProfileIdSchema }),
  ]),
);
export type ConcreteProfileSelection = z.infer<
  typeof concreteProfileSelectionSchema
>;

/**
 * `agent.create@1.0` - agent-to-agent spawn. The sender (an agent already
 * running in the epic) asks the host to mint a new agent record.
 *
 *   - `surface` / `harnessId` non-null → use the requested surface/harness.
 *   - `surface` null, `harnessId` non-null → infer surface from the sender
 *     and requested harness.
 *   - both null → inherit the sender agent's surface and harness.
 *
 * `model`, `agentMode`, `reasoningEffort`, and `fastMode` are explicit
 * nullable overrides. `null` means "not requested"; the resolver fills
 * defaults and returns warnings for currently unsupported combinations instead
 * of rejecting the whole create. `permissionMode` arrives in v3 below; v1 and
 * v2 remain frozen to their released request shapes.
 *
 * The new agent's `parentId` is set to `senderAgentId` so the epic projection
 * can render the spawn lineage without a separate join.
 *
 * `profileId` is the explicit per-child profile override: `null` inherits
 * the sender agent's profile (the default per the multi-profile decision
 * log), a string pins the child to that specific logged-in profile
 * (subscription). Defaulted so requests built before profiles existed still
 * parse.
 *
 * Frozen at v1.0: `agent.create@2.0` (below) replaces `profileId` with the
 * explicit `profileSelection` model above; see `agentCreateUpgradeV10ToV20` /
 * `agentCreateDowngradeV20ToV10` in `contracts.ts` for the bridge.
 */
export const createAgentRequestSchema = lazySchema(() =>
  z.object({
    senderAgentId: z.string(),
    epicId: z.string(),
    name: z.string().min(1).nullable().default(null),
    surface: z.enum(["gui", "tui"]).nullable(),
    harnessId: agentFacingHarnessIdSchema.nullable(),
    model: z.string().nullable(),
    agentMode: agentModeSchema.nullable(),
    reasoningEffort: z.string().nullable(),
    fastMode: z.boolean().nullable(),
    workspace: createAgentWorkspaceSchema,
    profileId: z.string().nullable().default(null),
  }),
);
export type CreateAgentRequest = z.infer<typeof createAgentRequestSchema>;

export const createAgentResponseSchema = lazySchema(() =>
  z.object({
    agentId: z.string(),
    warnings: z.array(z.string()),
  }),
);
export type CreateAgentResponse = z.infer<typeof createAgentResponseSchema>;

/**
 * Frozen `agent.create@2.0` request - identical to v1.0 except the nullable
 * `profileId` override is replaced by an explicit `profileSelection` (see
 * `ProfileSelection` above). Removing `profileId` is why this ships as a new
 * major rather than an additive minor: v1.0 stays frozen and reachable
 * through `agentCreateUpgradeV10ToV20` / `agentCreateDowngradeV20ToV10` in
 * `contracts.ts`. The response is unchanged (same `warnings` list), so
 * `agent.create@2.0` reuses `createAgentResponseSchema` directly.
 */
export const createAgentRequestSchemaV20 = lazySchema(() =>
  z.object({
    senderAgentId: z.string(),
    epicId: z.string(),
    name: z.string().min(1).nullable().default(null),
    surface: z.enum(["gui", "tui"]).nullable(),
    harnessId: agentFacingHarnessIdSchema.nullable(),
    model: z.string().nullable(),
    agentMode: agentModeSchema.nullable(),
    reasoningEffort: z.string().nullable(),
    fastMode: z.boolean().nullable(),
    workspace: createAgentWorkspaceSchema,
    profileSelection: profileSelectionSchema,
  }),
);
export type CreateAgentRequestV20 = z.infer<typeof createAgentRequestSchemaV20>;

/**
 * `agent.create@3.0` adds the required permission-mode choice. `null` is a
 * compatibility-only sentinel emitted by the v2->v3 upgrade path so released
 * callers retain their legacy sender-inheritance behavior; current tool/CLI
 * callers always send a concrete mode. Making the field required keeps the
 * released v2.0 wire immutable.
 */
/**
 * `agentMode` is RETAINED here even though Epic Mode was removed from the
 * product. v3.0 is itself released (it shipped in the v1.1.8 tags), so a
 * current client and a v1.1.8 host both negotiate 3.0 and NO bridge runs
 * between them - dropping the key would simply be rejected by that host, which
 * still requires it. Callers state the one remaining mode; the field goes when
 * the released client/host floor passes this version.
 */
export const createAgentRequestSchemaV30 = lazySchema(() =>
  createAgentRequestSchemaV20.extend({
    permissionMode: permissionModeSchema.nullable(),
  }),
);
export type CreateAgentRequestV30 = z.infer<typeof createAgentRequestSchemaV30>;

/**
 * `agent.create@3.1` adds the new agent's routing choice - what it does on a
 * usage limit or an error - the same field, with the same meaning, as
 * `agent.configure@7.1`. `null` leaves the agent on the default (`policy`,
 * following the device's routing); a concrete value is written into the
 * record at creation. A request-only minor, so the released 3.0 line is
 * untouched; a 3.0 host strips the field it does not know, which is why a
 * caller that relies on it pins a 3.1 floor on the request.
 */
export const createAgentRequestSchemaV31 = lazySchema(() =>
  createAgentRequestSchemaV30.extend({
    routing: chatRoutingSchema.nullable(),
  }),
);
export type CreateAgentRequestV31 = z.infer<typeof createAgentRequestSchemaV31>;

/**
 * `agent.create@3.2`: a named tier wins over `fastMode`. Null/omitted
 * tier uses the boolean: true selects the first upgrade, false/null the default.
 */
export const createAgentRequestSchemaV32 = lazySchema(() =>
  createAgentRequestSchemaV31.extend({
    serviceTier: z.string().nullable().optional(),
  }),
);
export type CreateAgentRequestV32 = z.infer<typeof createAgentRequestSchemaV32>;

// The sender's own host resolves the selector and routes the create.
export const createAgentRequestSchemaV33 = lazySchema(() =>
  createAgentRequestSchemaV32.extend({
    targetHost: z.string().min(1).optional(),
    targetDefaultProfile: z.literal(true).optional(),
  }),
);
export type CreateAgentRequestV33 = z.infer<typeof createAgentRequestSchemaV33>;

export const agentSelectionGuideRequestSchema = lazySchema(() =>
  z.object({
    epicId: z.string(),
    senderAgentId: z.string(),
  }),
);
export type AgentSelectionGuideRequest = z.infer<
  typeof agentSelectionGuideRequestSchema
>;

// A single contributing guide file. Hosts emit workspace sources before the
// global source, with higher priority values for more specific workspaces.
// Clients sort by priority and layer workspace instructions over the global
// guide. The paths are kept for attribution in the rendered instructions.
export const agentSelectionGuideSourceSchema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    z.object({
      kind: z.literal("workspace"),
      workspacePath: z.string(),
      path: z.string(),
      priority: z.number(),
      content: z.string(),
    }),
    z.object({
      kind: z.literal("global"),
      path: z.string(),
      priority: z.number(),
      content: z.string(),
    }),
  ]),
);
export type AgentSelectionGuideResponseSource = z.infer<
  typeof agentSelectionGuideSourceSchema
>;

export const agentSelectionGuideResponseSchema = lazySchema(() =>
  z.discriminatedUnion("status", [
    z.object({
      status: z.literal("found"),
      sources: z.array(agentSelectionGuideSourceSchema),
    }),
    z.object({
      status: z.literal("not_found"),
      message: z.string(),
    }),
  ]),
);
export type AgentSelectionGuideResponse = z.infer<
  typeof agentSelectionGuideResponseSchema
>;

// Settings/onboarding surface for the global guide file (~/.traycer/...).
// Distinct from `agent.selectionGuide`, which serves the guide to an agent.
// These are default-host scoped and carry no epic. Provider choices are
// already host state, so the host computes the generated default from its
// current provider configuration.
export const agentSelectionGuideGlobalGetRequestSchema = lazySchema(() =>
  z.object({}),
);
export type AgentSelectionGuideGlobalGetRequest = z.infer<
  typeof agentSelectionGuideGlobalGetRequestSchema
>;

// The answer of `agent.selectionGuide.getGlobal@1.0` - FROZEN.
export const agentSelectionGuideGlobalGetResponseSchemaV10 = lazySchema(() =>
  z.object({
    content: z.string(),
    generatedDefaultContent: z.string(),
  }),
);

export const agentSelectionGuideGlobalGetResponseSchema = lazySchema(() =>
  agentSelectionGuideGlobalGetResponseSchemaV10.extend({
    /**
     * `true` when the guide can't be changed through this host: a client shows
     * `content` as it comes and offers no save and no reset, even where the
     * host still has those methods. Absent or `false`, they decide.
     */
    readOnly: z.boolean().optional(),
  }),
);
export type AgentSelectionGuideGlobalGetResponse = z.infer<
  typeof agentSelectionGuideGlobalGetResponseSchema
>;

export const agentSelectionGuideGlobalOnboardingDraftGetRequestSchema =
  lazySchema(() => z.object({}));
export type AgentSelectionGuideGlobalOnboardingDraftGetRequest = z.infer<
  typeof agentSelectionGuideGlobalOnboardingDraftGetRequestSchema
>;

export const agentSelectionGuideGlobalOnboardingDraftGetResponseSchema =
  lazySchema(() =>
    z.object({
      content: z.string().nullable(),
      generatedDefaultContent: z.string(),
      providersSettled: z.boolean(),
    }),
  );
export type AgentSelectionGuideGlobalOnboardingDraftGetResponse = z.infer<
  typeof agentSelectionGuideGlobalOnboardingDraftGetResponseSchema
>;

export const agentSelectionGuideGlobalSetRequestSchema = lazySchema(() =>
  z.object({
    content: z.string(),
  }),
);
export type AgentSelectionGuideGlobalSetRequest = z.infer<
  typeof agentSelectionGuideGlobalSetRequestSchema
>;

export const agentSelectionGuideGlobalSetResponseSchema = lazySchema(() =>
  z.object({
    content: z.string(),
    generatedDefaultContent: z.string(),
  }),
);
export type AgentSelectionGuideGlobalSetResponse = z.infer<
  typeof agentSelectionGuideGlobalSetResponseSchema
>;

export const agentSelectionGuideGlobalResetRequestSchema = lazySchema(() =>
  z.object({}),
);
export type AgentSelectionGuideGlobalResetRequest = z.infer<
  typeof agentSelectionGuideGlobalResetRequestSchema
>;

export const agentSelectionGuideGlobalResetResponseSchema = lazySchema(() =>
  z.object({
    content: z.string(),
    generatedDefaultContent: z.string(),
  }),
);
export type AgentSelectionGuideGlobalResetResponse = z.infer<
  typeof agentSelectionGuideGlobalResetResponseSchema
>;

export const listHarnessModelsRequestSchemaV10 = lazySchema(() =>
  z.object({
    epicId: z.string(),
    senderAgentId: z.string(),
    harnessId: agentFacingHarnessIdSchema,
  }),
);
export type ListHarnessModelsRequestV10 = z.infer<
  typeof listHarnessModelsRequestSchemaV10
>;

export const listHarnessModelsRequestSchemaV20 = lazySchema(() =>
  z.object({
    epicId: z.string().nullable().default(null),
    senderAgentId: z.string().nullable().default(null),
    harnessId: agentFacingHarnessIdSchema,
  }),
);
/** `agent.listHarnessModels@2.1`: null selects the ambient login. */
export const listHarnessModelsRequestSchemaV21 = lazySchema(() =>
  listHarnessModelsRequestSchemaV20.extend({
    profileId: z.string().nullable().optional(),
  }),
);
export const listHarnessModelsRequestSchema = lazySchema(() =>
  listHarnessModelsRequestSchemaV21.extend({
    targetHost: z.string().min(1).optional(),
    defaultModelFor: z
      .object({ workingDirectory: z.string().min(1).nullable() })
      .optional(),
  }),
);
export type ListHarnessModelsRequest = z.infer<
  typeof listHarnessModelsRequestSchema
>;

export const harnessModelSummarySchemaV20 = lazySchema(() =>
  z.object({
    id: z.string(),
    reasoningEfforts: z.array(z.string()),
    fastModeAvailable: z.boolean(),
  }),
);
export const harnessModelSummarySchemaV21 = lazySchema(() =>
  harnessModelSummarySchemaV20.extend({
    serviceTiers: z.array(z.string()),
  }),
);
export const harnessModelSummarySchema = lazySchema(() =>
  harnessModelSummarySchemaV21.extend({
    // Provider-reported targets can float or be duplicated; display only,
    // never a replacement for the caller's stored model selection.
    resolvedModel: z.string().nullable(),
  }),
);
export type HarnessModelSummary = z.infer<typeof harnessModelSummarySchema>;

/** Frozen response for `agent.listHarnessModels@1.0` and `@2.0`. */
export const listHarnessModelsResponseSchemaV20 = lazySchema(() =>
  z.object({
    harnessId: agentFacingHarnessIdSchema,
    models: z.array(harnessModelSummarySchemaV20),
  }),
);

export const listHarnessModelsResponseSchemaV21 = lazySchema(() =>
  z.object({
    harnessId: agentFacingHarnessIdSchema,
    profileId: z.string().nullable(),
    models: z.array(harnessModelSummarySchemaV21),
  }),
);
export const listHarnessModelsResponseSchemaV22 = lazySchema(() =>
  listHarnessModelsResponseSchemaV21.extend({
    models: z.array(harnessModelSummarySchema),
  }),
);
export const listHarnessModelsResponseSchema = lazySchema(() =>
  listHarnessModelsResponseSchemaV22.extend({
    defaultModel: z.string().min(1).optional(),
  }),
);
export type ListHarnessModelsResponse = z.infer<
  typeof listHarnessModelsResponseSchema
>;

/**
 * Per-row shape returned by `agent.list@1.0`. A flat array (not a
 * uuid-keyed map) so the wire shape lines up with `listEpicCollaborators`
 * and the rest of the `list*` family in this registry.
 *
 * `surface` lets a caller route to the right per-agent UI (e.g. a GUI chat
 * interface vs a TUI terminal interface) without a second round-trip.
 * `isLocal` is the host's authoritative answer to "did I mint this
 * session?" - `hostId` equals the responding host's id. Cross-host
 * entries are returned for read-only enumeration; mutating RPCs
 * (`agent.sendMessage`) reject them with `RECEIVER_NOT_LOCAL` until the
 * relay/mailbox transport lands.
 */
const releasedAgentSummarySchema = lazySchema(() =>
  z.object({
    id: z.string(),
    parentId: z.string().nullable(),
    hostId: z.string(),
    isLocal: z.boolean(),
    surface: z.enum(["gui", "tui"]),
    harnessId: harnessIdSchema.nullable(),
    isSelf: z.boolean(),
    /**
     * Human-facing title of the chat/TUI agent. Sourced from the epic Y.Doc
     * (which replicates cross-host), so it is populated for every row regardless
     * of locality - unlike `folderPaths`/`active`, which are local-only. `null`
     * when the agent has not been titled yet.
     */
    title: z.string().nullable(),
    capabilities: z.object({
      readTranscript: z.boolean(),
      sendMessage: z.boolean(),
    }),
    /**
     * Whether the agent is actively executing right now - a GUI turn running
     * or a TUI CLI producing output. Sourced from the activity tracker's
     * `hasActivity` level (NOT effective-active: an agent merely owing an A2A
     * reply is not "working"). `false` for cross-host rows and whenever the
     * responding host has no activity tracker wired.
     */
    active: z.boolean(),
    /**
     * Absolute working directories the agent runs against, so a caller can see
     * where each agent operates. For an agent bound to git worktrees these are
     * the worktree paths; otherwise the epic's workspace folders (TUI agents
     * persist their own; GUI chats inherit the epic's). Empty for cross-host
     * GUI rows whose local paths the responding host cannot resolve.
     */
    folderPaths: z.array(z.string()),
    /**
     * Whether the agent runs in a dedicated git worktree (any bound entry is in
     * worktree mode) rather than directly in a workspace folder. `false` for
     * cross-host rows and agents with no local worktree binding.
     */
    isWorktree: z.boolean(),
  }),
);

export const agentRunConfigSchemaV102 = lazySchema(() =>
  z.object({
    model: z.union([
      z.object({ kind: z.literal("concrete"), slug: z.string() }),
      z.object({ kind: z.literal("provider-default") }),
    ]),
    reasoningEffort: z.string().nullable(),
    fastMode: z.boolean().nullable(),
  }),
);
/**
 * The `agent.list@10.3` run config, frozen with that row when `@10.4` added
 * the `screened` reach. Hand-frozen, so a key added to the head cannot reach
 * it.
 */
export const agentRunConfigSchemaV103 = lazySchema(() =>
  agentRunConfigSchemaV102.extend({
    serviceTier: z.string().nullable(),
  }),
);
/** `agent.list@10.3`: the concrete tier, or null when none is reported. */
export const agentRunConfigSchema = lazySchema(() =>
  agentRunConfigSchemaV102.extend({
    serviceTier: z.string().nullable(),
  }),
);
export type AgentRunConfig = z.infer<typeof agentRunConfigSchema>;

/**
 * The `agent.list@9.0` row: the released base plus `runConfig`, with the
 * harness id pinned to the set major 9 shipped.
 *
 * It was suffixed when `@9.1` moved the head off it, and at that point it was
 * NOT an id freeze: it extended the live `releasedAgentSummarySchema`, so a new
 * harness id reached a `@9.0` caller. That stopped being correct when `1.5.0`
 * shipped major 9. Both minors now pin `guiHarnessIdSchemaV90` and major 10
 * carries what came after, exactly as the suffixed copies below do for the
 * majors before it.
 */
export const agentSummarySchemaV90 = lazySchema(() =>
  releasedAgentSummarySchema.extend({
    harnessId: guiHarnessIdSchemaV90.nullable(),
    runConfig: agentRunConfigSchemaV102.nullable().default(null),
  }),
);
export type AgentSummaryV90 = z.infer<typeof agentSummarySchemaV90>;

/**
 * The `agent.list@9.1` row: `@9.0`'s plus the terminal-agent session facet,
 * frozen at the same harness id set (`agentSummarySchemaV90` pins the ids
 * `1.5.0` shipped, so this extension does too). Released in `1.5.0`; `@9.2`
 * took the canonical alias next, and major 10 is the head.
 */
export const agentSummarySchemaV91 = lazySchema(() =>
  agentSummarySchemaV90.extend({
    sessionState: agentSessionStateSchema.nullable(),
    lastExit: agentSessionLastExitSchema.nullable(),
  }),
);
export type AgentSummaryV91 = z.infer<typeof agentSummarySchemaV91>;

// ── `agent.list@9.1`: is a silent peer asleep, or over? ────────────────────
//
// `active` answers whether an agent is executing RIGHT NOW, and nothing on
// this row answered what a `false` means. An orchestrator enumerating its
// peers saw the same row for an agent between turns, an agent whose session
// was idle-reaped, and an agent that was archived - so a reaped peer read as
// dead and stopped being addressed, which is the misreading
// `agent-session-state.ts` exists to fix. A reaped agent resumes on the next
// message; the caller just had no way to know that.
//
//
// Two plain added keys, so a `@9.0` caller's schema strips them and the
// downgrade bridges keep working unchanged - each reparses through a frozen
// summary that drops the pair on the way out. The field docs live on the head
// row below, which carries both keys live.

// ── `agent.list@9.2`: is this agent archived? ──────────────────────────────
//
// The host has always known. It marked archived rows on the direct A2A tool
// listing and nowhere else, because the flag was a tool-side extension the
// wire row had no key for: an `agent.list` RPC answer was parsed through this
// schema and lost it. So `traycer agent list --json` could not tell an
// archived agent from an idle live one, and `sessionState` is no substitute -
// it is `null` on every GUI chat by design.
//
//
// One plain added key on a non-strict row, so a `@9.1` or `@9.0` caller's
// schema strips it, and the eight major-9 downgrade bridges keep working
// unchanged - each reparses through a frozen summary that drops it.
//
// Frozen when `commandcode` opened major 10: like `@9.1` it extends
// `agentSummarySchemaV90`, so it stays at the harness id set `1.5.0` shipped.
export const agentSummarySchemaV92 = lazySchema(() =>
  agentSummarySchemaV91.extend({
    archived: z.boolean().nullable(),
  }),
);
export type AgentSummaryV92 = z.infer<typeof agentSummarySchemaV92>;

// ── `agent.list@10.1`: which profile and mode does this agent run on? ─────
//
// `agent.configure` takes the whole run tuple - `traycer agent configure`
// requires `--profile`, and an omitted `--permission-mode` becomes
// `full_access` - yet nothing a script could read named either half, so
// restating an agent's tuple to change one part of it meant guessing the
// rest. The host already reads both for the A2A `traycer_list_agents`
// listing; the wire row had no key for them, so `traycer agent list --json`
// lost them.
//
// Two plain added keys on a non-strict row, so a 10.0 caller's schema strips
// them, and the nine major-10 downgrade bridges keep working unchanged - each
// reparses through a frozen summary that drops the pair on the way out.

/**
 * The `agent.list@10.0` row, frozen when `@10.1` put the run tuple on the
 * head. RELEASED (`host-v1.5.1` registers `@10.0`), so it never grows a key
 * again. Hand-frozen off the released base, not `.omit()`ted off the live
 * head, so a key added to the head cannot reach it; the harness id stays the
 * live enum both minors share, as a minor may not grow it.
 */
export const agentSummarySchemaV100 = lazySchema(() =>
  releasedAgentSummarySchema.extend({
    runConfig: agentRunConfigSchemaV102.nullable().default(null),
    sessionState: agentSessionStateSchema.nullable(),
    lastExit: agentSessionLastExitSchema.nullable(),
    archived: z.boolean().nullable(),
  }),
);
export type AgentSummaryV100 = z.infer<typeof agentSummarySchemaV100>;

// ── `agent.list@10.2`: can a message from this host reach the agent? ───────
//
// Two more plain added keys on the non-strict row: `reach` and
// `hostConnectivity`. A 10.1 caller's schema strips them, and the downgrade
// bridges reparse through a frozen summary that drops them on the way out.

/**
 * The `agent.list@10.1` row, frozen when `@10.2` put `reach` and
 * `hostConnectivity` on the head. Served by hosts built from `main` since the
 * run tuple landed, so it never grows a key again. Built off the frozen
 * `@10.0` row, so a key added to the head cannot reach it.
 */
export const agentSummarySchemaV101 = lazySchema(() =>
  agentSummarySchemaV100.extend({
    profile: z.string().nullable(),
    permissionMode: permissionModeSchema.nullable(),
  }),
);
export type AgentSummaryV101 = z.infer<typeof agentSummarySchemaV101>;

/**
 * Whether the answering host can reach the agent's host for the caller:
 * `same_principal` when both hosts belong to one principal,
 * `other_principal` when the agent's host is a collaborator's or another
 * team's, `null` when this host cannot say (a host that predates the field).
 */
export const agentReachSchema = lazySchema(() =>
  z.enum(["same_principal", "other_principal"]),
);
export type AgentReach = z.infer<typeof agentReachSchema>;

/** Frozen `agent.list@10.2` row, before service tiers. */
export const agentSummarySchemaV102 = lazySchema(() =>
  agentSummarySchemaV101.extend({
    reach: agentReachSchema.nullable(),
    hostConnectivity: lastKnownConnectivitySchema,
  }),
);

/**
 * Frozen `agent.list@10.3` row, before the `screened` reach: `reach` keeps the
 * two values a 10.3 peer's enum accepts.
 */
export const agentSummarySchemaV103 = lazySchema(() =>
  agentSummarySchemaV102.extend({
    runConfig: agentRunConfigSchemaV103.nullable().default(null),
  }),
);

/**
 * `agent.list@10.4`'s reach: {@link agentReachSchema}'s two values, and
 * `screened` for another team's bot that a message from this host reaches
 * only through that team's review. A host answers `screened` to a `@10.4`
 * caller only, and `other_principal` in its place to an older one, which can
 * send it nothing either (`responseGrowthProjectionGated`).
 */
export const agentListReachSchema = lazySchema(() =>
  z.enum(["same_principal", "other_principal", "screened"]),
);
export type AgentListReach = z.infer<typeof agentListReachSchema>;

// THE CANONICAL NAME STAYS ON THE HEAD, which is the rule
// `head-names-canonical-alias.test.ts` enforces: writing the new row under a
// suffix would leave `agentSummarySchema` exported, structurally plausible and
// backing nothing, while every import site still read like the live line.
//
// Built off the live base rather than `agentSummarySchemaV90`, which pins the
// harness id major 9 shipped: this row is the head (major 10) and tracks the
// live enum. It carries every key the frozen major-9 minors carry
// (`runConfig`, the session facet, `archived`), so a 10.4 answer downgrades to
// 9.2 by dropping rows, the run tuple, the reach pair and the service tier.
export const agentSummarySchema = lazySchema(() =>
  releasedAgentSummarySchema.extend({
    runConfig: agentRunConfigSchema.nullable().default(null),
    /**
     * The agent's session as its BINDING host knows it, or `null` when this
     * host cannot know - a cross-host row, a GUI chat (which has no PTY session
     * to be asleep), or a record written before the facet existed.
     */
    sessionState: agentSessionStateSchema.nullable(),
    /**
     * Why the last session ended, for a `sleeping` agent. Display metadata: all
     * four reasons resume identically, so a caller must never branch on it to
     * decide whether the agent can be addressed.
     */
    lastExit: agentSessionLastExitSchema.nullable(),
    /**
     * Whether the agent is archived, or `null` when the answering host
     * predates the field and was never asked.
     *
     * `null` is NEVER "not archived". It is the same vocabulary `sessionState`
     * uses for "this answer cannot say", and a reader that folds it into
     * `false` reports an archived agent on an older host as live.
     */
    archived: z.boolean().nullable(),
    /**
     * The provider profile the agent's next turn runs on, in the form
     * `agent.configure` takes back: `"ambient"` for the provider's own login,
     * else the managed profile id.
     *
     * `null` when this answer cannot say, never "ambient": a terminal agent
     * (its record names no profile), a chat with no run settings, a remote
     * row without an authorized owning-host answer, a row owned by another
     * user, or an answering host that
     * predates the field.
     */
    profile: z.string().nullable(),
    /**
     * The permission mode the agent's next turn runs in, as `agent.configure`
     * takes it back. `null` on exactly the rows `profile` is `null` on, and
     * never a stand-in for `full_access`.
     */
    permissionMode: permissionModeSchema.nullable(),
    /**
     * Whether a message from this host can reach the agent, or `null` when the
     * answering host predates the field. An `other_principal` agent is listed
     * and its transcript may be readable, but `agent.sendMessage` refuses it
     * with `principal_mismatch`. A `screened` agent is another team's bot: a
     * message to it is held for that team's review, the bot never replies,
     * and the sender receives the team's decision as a message from Traycer.
     * Its `capabilities.sendMessage` is true only for a caller that can
     * receive that decision (an agent with an inbox).
     */
    reach: agentListReachSchema.nullable(),
    /**
     * What the answering host last observed about the agent's host. `unknown`
     * unless a source this host is authorized to read said otherwise, and
     * never `offline` for want of one.
     */
    hostConnectivity: lastKnownConnectivitySchema,
  }),
);
export type AgentSummary = z.infer<typeof agentSummarySchema>;

export const listAgentsScopeSchema = lazySchema(() => z.enum(["user", "all"]));
export type ListAgentsScope = z.infer<typeof listAgentsScopeSchema>;

export const listAgentsRequestSchema = lazySchema(() =>
  z.object({
    epicId: z.string(),
    senderAgentId: z.string(),
    scope: listAgentsScopeSchema,
  }),
);
export type ListAgentsRequest = z.infer<typeof listAgentsRequestSchema>;

export const listAgentsResponseSchema = lazySchema(() =>
  z.object({
    caller: z.object({
      agentId: z.string(),
      canSendMessages: z.boolean(),
    }),
    scope: listAgentsScopeSchema,
    agents: z.array(agentSummarySchema),
  }),
);
export type ListAgentsResponse = z.infer<typeof listAgentsResponseSchema>;

// ── Frozen protocol-v1.0 agent.list response ───────────────────────────────
// `agent.list` enumerates every agent in the epic - including ACP GUI harness
// chats a newer client created - and the `traycer` CLI inlines the protocol at
// build time, so an old CLI would hit a strict enum on those rows. v1.0 is
// frozen; the v2.0 line carries them and a v2→v1 bridge drops them for v1.0
// callers. Do not add new harnesses here - use the existing v2 bridge.
export const agentSummarySchemaV10 = lazySchema(() =>
  releasedAgentSummarySchema.extend({
    harnessId: harnessIdSchema
      .extract(["claude", "codex", "opencode", "traycer", "cursor"])
      .nullable(),
  }),
);
export const listAgentsResponseSchemaV10 = lazySchema(() =>
  listAgentsResponseSchema.extend({
    agents: z.array(agentSummarySchemaV10),
  }),
);
export type ListAgentsResponseV10 = z.infer<typeof listAgentsResponseSchemaV10>;

// ── Frozen protocol-v2.0 agent.list response (before Amp) ──────────────────
// `agent.list` enumerates every agent in the epic - including Amp GUI harness
// chats a newer client created - so an already-shipped v2.0 client (which
// predates Amp) would hit a strict enum on those rows. v2.0 is frozen here as
// actually shipped (before Amp). Do not add new harnesses here - use the
// existing version bridges.
export const agentSummarySchemaV20 = lazySchema(() =>
  releasedAgentSummarySchema.extend({
    harnessId: guiHarnessIdSchemaV20.nullable(),
  }),
);
export const listAgentsResponseSchemaV20 = lazySchema(() =>
  listAgentsResponseSchema.extend({
    agents: z.array(agentSummarySchemaV20),
  }),
);
export type ListAgentsResponseV20 = z.infer<typeof listAgentsResponseSchemaV20>;

// ── Frozen protocol-v3.0 agent.list response (with Amp, before Devin/Pi) ───
// `agent.list` enumerates every agent in the epic - including Devin/Pi GUI
// harness chats a newer client created - so an already-shipped v3.0 client
// would hit a strict enum on those rows. v3.0 is frozen here as actually
// shipped (with Amp). Do not add new harnesses here - use the existing
// version bridges.
export const agentSummarySchemaV30 = lazySchema(() =>
  releasedAgentSummarySchema.extend({
    harnessId: guiHarnessIdSchemaV30.nullable(),
  }),
);
export const listAgentsResponseSchemaV30 = lazySchema(() =>
  listAgentsResponseSchema.extend({
    agents: z.array(agentSummarySchemaV30),
  }),
);
export type ListAgentsResponseV30 = z.infer<typeof listAgentsResponseSchemaV30>;

// ── Frozen protocol-v4.0 agent.list response (with Devin/Pi, pre-Hermes/omp) ─
// `agent.list` enumerates every agent in the epic - including Hermes/omp GUI
// harness chats a newer client created - so an already-shipped v4.0 client
// would hit a strict enum on those rows. v4.0 is frozen here as actually
// shipped (with Devin/Pi); the v5.0 line carries Hermes/omp rows and v5→v4 /
// v5→v3 / v5→v2 / v5→v1 bridges drop them for older callers. Do not add new
// harnesses here - use the existing v5 bridge.
export const agentSummarySchemaV40 = lazySchema(() =>
  releasedAgentSummarySchema.extend({
    harnessId: guiHarnessIdSchemaV40.nullable(),
  }),
);
export const listAgentsResponseSchemaV40 = lazySchema(() =>
  listAgentsResponseSchema.extend({
    agents: z.array(agentSummarySchemaV40),
  }),
);
export type ListAgentsResponseV40 = z.infer<typeof listAgentsResponseSchemaV40>;

// ── Frozen protocol-v5.0 agent.list response (with Hermes, before omp) ──────
// `agent.list` enumerates every agent in the epic - including omp GUI harness
// chats a newer client created - so an already-shipped v5.0 client would hit a
// strict enum on those rows. This line IS released (`cli-v1.1.8` /
// `host-v1.1.8`, both tagged 2026-07-25), so it is frozen here as actually
// shipped; the v6.0 line carries omp rows and v6→v5 … v6→v1 bridges drop them
// for older callers. Do not add new harnesses here - use the existing v6
// bridge.
export const agentSummarySchemaV50 = lazySchema(() =>
  releasedAgentSummarySchema.extend({
    harnessId: guiHarnessIdSchemaV50.nullable(),
  }),
);
export const listAgentsResponseSchemaV50 = lazySchema(() =>
  listAgentsResponseSchema.extend({
    agents: z.array(agentSummarySchemaV50),
  }),
);
export type ListAgentsResponseV50 = z.infer<typeof listAgentsResponseSchemaV50>;

// ── Frozen protocol-v6.0 agent.list response (with omp, pre-Hugging Face) ───
// `agent.list` enumerates every agent in the epic - including Hugging Face GUI
// harness chats a newer client created - so an already-shipped v6.0 client
// would hit a strict enum on those rows. This line IS released (`cli-v1.1.9` /
// `host-v1.1.9`, both tagged 2026-07-29), so it is frozen here as actually
// shipped; the v7.0 line carries Hugging Face rows and v7→v6 … v7→v1 bridges
// drop them for older callers. Do not add new harnesses here - use the
// existing v7 bridge.
export const agentSummarySchemaV60 = lazySchema(() =>
  releasedAgentSummarySchema.extend({
    harnessId: guiHarnessIdSchemaV60.nullable(),
  }),
);
export const listAgentsResponseSchemaV60 = lazySchema(() =>
  listAgentsResponseSchema.extend({
    agents: z.array(agentSummarySchemaV60),
  }),
);
export type ListAgentsResponseV60 = z.infer<typeof listAgentsResponseSchemaV60>;

// ── Frozen protocol-v7.0 agent.list response (with Hugging Face, pre-Reasonix)
// `agent.list` enumerates every agent in the epic - including Reasonix GUI
// harness chats a newer client created - so an already-shipped v7.0 client
// would hit a strict enum on those rows. This line IS released (`cli-v1.2.0` /
// `host-v1.2.0`, both tagged 2026-08-24), so it is frozen here as actually
// shipped; the v8.0 line carries Reasonix rows and v8→v7 … v8→v1 bridges drop
// them for older callers. Do not add new harnesses here - use the existing v8
// bridge.
//
// The row body is hand-frozen off `releasedAgentSummarySchema` plus the
// `runConfig` field v7.0 shipped, rather than `agentSummarySchema.extend(...)`:
// pinning only the id over a LIVE body is the half-freeze
// `guiHarnessOptionBaseShapeV70` had to correct in `gui/unary-schemas.ts`. A
// field added to `agentSummarySchema` must not widen this released line.
export const agentSummarySchemaV70 = lazySchema(() =>
  releasedAgentSummarySchema.extend({
    harnessId: guiHarnessIdSchemaV70.nullable(),
    runConfig: agentRunConfigSchemaV102.nullable().default(null),
  }),
);
export const listAgentsResponseSchemaV70 = lazySchema(() =>
  listAgentsResponseSchema.extend({
    agents: z.array(agentSummarySchemaV70),
  }),
);
export type ListAgentsResponseV70 = z.infer<typeof listAgentsResponseSchemaV70>;

// ── Frozen protocol-v8.0 agent.list response (with Reasonix, pre-Antigravity)
// This line IS released (`cli-v1.3.0` / `host-v1.3.0`), and was cut from a
// branch that predates Antigravity - so it shipped the twenty-id set and is
// frozen here as actually shipped. v9.0 carries Antigravity rows and v9→v8 …
// v9→v1 bridges drop them for older callers. Do not add new harnesses here.
//
// Hand-frozen off `releasedAgentSummarySchema` for the same reason v7.0 is: a
// field added to the live `agentSummarySchema` must not widen a released line.
export const agentSummarySchemaV80 = lazySchema(() =>
  releasedAgentSummarySchema.extend({
    harnessId: guiHarnessIdSchemaV80.nullable(),
    runConfig: agentRunConfigSchemaV102.nullable().default(null),
  }),
);
export const listAgentsResponseSchemaV80 = lazySchema(() =>
  listAgentsResponseSchema.extend({
    agents: z.array(agentSummarySchemaV80),
  }),
);
export type ListAgentsResponseV80 = z.infer<typeof listAgentsResponseSchemaV80>;

/**
 * The `agent.list@9.0` response, frozen off the canonical one the head now
 * carries. See {@link agentSummarySchemaV90}.
 */
export const listAgentsResponseSchemaV90 = lazySchema(() =>
  listAgentsResponseSchema.extend({
    agents: z.array(agentSummarySchemaV90),
  }),
);
export type ListAgentsResponseV90 = z.infer<typeof listAgentsResponseSchemaV90>;

/**
 * The `agent.list@9.1` response, frozen off the canonical one when `@9.2` put
 * `archived` on the row. Released (`host-v1.4.2` registers `@9.1`), so this
 * line never grows a key again. See {@link agentSummarySchemaV91}.
 */
export const listAgentsResponseSchemaV91 = lazySchema(() =>
  listAgentsResponseSchema.extend({
    agents: z.array(agentSummarySchemaV91),
  }),
);
export type ListAgentsResponseV91 = z.infer<typeof listAgentsResponseSchemaV91>;

/**
 * The `agent.list@9.2` response, frozen off the canonical one when
 * `commandcode` opened major 10. See {@link agentSummarySchemaV92}.
 */
export const listAgentsResponseSchemaV92 = lazySchema(() =>
  listAgentsResponseSchema.extend({
    agents: z.array(agentSummarySchemaV92),
  }),
);
export type ListAgentsResponseV92 = z.infer<typeof listAgentsResponseSchemaV92>;

/**
 * The `agent.list@10.0` response, frozen when `@10.1` put the run tuple on the
 * row. See {@link agentSummarySchemaV100}.
 */
export const listAgentsResponseSchemaV100 = lazySchema(() =>
  listAgentsResponseSchema.extend({
    agents: z.array(agentSummarySchemaV100),
  }),
);
export type ListAgentsResponseV100 = z.infer<
  typeof listAgentsResponseSchemaV100
>;

/**
 * The `agent.list@10.1` response, frozen when `@10.2` put `reach` and
 * `hostConnectivity` on the row. See {@link agentSummarySchemaV101}.
 */
export const listAgentsResponseSchemaV101 = lazySchema(() =>
  listAgentsResponseSchema.extend({
    agents: z.array(agentSummarySchemaV101),
  }),
);
export type ListAgentsResponseV101 = z.infer<
  typeof listAgentsResponseSchemaV101
>;

export const listAgentsResponseSchemaV102 = lazySchema(() =>
  listAgentsResponseSchemaV101.extend({
    agents: z.array(agentSummarySchemaV102),
  }),
);

/**
 * The `agent.list@10.3` response, frozen when `@10.4` added the `screened`
 * reach. See {@link agentSummarySchemaV103}.
 */
export const listAgentsResponseSchemaV103 = lazySchema(() =>
  listAgentsResponseSchemaV101.extend({
    agents: z.array(agentSummarySchemaV103),
  }),
);
export type ListAgentsResponseV103 = z.infer<
  typeof listAgentsResponseSchemaV103
>;

/**
 * `agent.sendMessage@1.0` - fire-and-forget enqueue from one agent to
 * another. Distinct from `chat.subscribe`'s `send` action: that surface
 * streams a turn back to a UI client; this surface hands a prompt off to
 * another agent's runtime and returns immediately. Any reply travels back
 * via a separate `agent.sendMessage` call from the receiver, with
 * `responseId` set to correlate against the original prompt.
 *
 *   - `expectReply` drives broker thread tracking. When `true`, the
 *     host registers a pending request (idempotent per sender→receiver
 *     pair) and returns its `responseId`; the receiver echoes that id on
 *     its final reply (sent as a separate `agent.sendMessage` with
 *     `expectReply=false`) to close the thread. The broker's inactivity
 *     sweep surfaces a stalled-receiver notice to the sender if no
 *     progress happens within the window.
 *   - When `expectReply=false`, a non-null `responseId` closes an open
 *     thread; a null `responseId` is a one-shot delivery the sender does
 *     not want correlated.
 *   - A receiver on another host is queued for that host through the
 *     cloud rather than delivered while the call runs.
 */
export const sendAgentMessageRequestSchema = lazySchema(() =>
  z.object({
    senderAgentId: z.string(),
    epicId: z.string(),
    receiverAgentId: z.string(),
    prompt: z.string(),
    responseId: z.string().nullable(),
    expectReply: z.boolean(),
  }),
);
export type SendAgentMessageRequest = z.infer<
  typeof sendAgentMessageRequestSchema
>;

/**
 * `agent.sendMessage@1.1` - adds `workspace`: an absolute folder path on the
 * RECEIVING agent's host for it to run in. It binds a receiver that has no
 * workspace yet, so the message can run, and is ignored when the receiver is
 * already bound (a send never rebinds an agent). `null` leaves the choice to
 * the host: an unbound receiver takes the local sender's primary workspace,
 * and otherwise the send is refused with `WORKSPACE_BINDING_REQUIRED`.
 */
export const sendAgentMessageRequestSchemaV11 = lazySchema(() =>
  sendAgentMessageRequestSchema.extend({
    workspace: z.string().nullable().default(null),
  }),
);
export type SendAgentMessageRequestV11 = z.infer<
  typeof sendAgentMessageRequestSchemaV11
>;

/**
 * `agent.sendMessage@1.2` - adds `attachments`: images in the SENDER's own
 * transcript, sent with the message as images. An entry is a file name, or the
 * 64-hex sha256 of an image the sender's transcript carries. A 64-hex entry is
 * first looked up as a hash across the sender chat's whole history, among two
 * kinds of record only: the images its resume triggers record as delivered,
 * and the `imageAttachment` nodes in its user messages' content. A hash found
 * there wins over any image whose file name is that same string, however
 * recent. Failing that, an entry is matched by file name against the sender
 * chat's image attachments, the newest message first and the first such image
 * within it. The receiver gets the image itself, not a description of it.
 * Empty sends text only.
 */
export const sendAgentMessageRequestSchemaV12 = lazySchema(() =>
  sendAgentMessageRequestSchemaV11.extend({
    attachments: z.array(z.string()).default([]),
  }),
);
export type SendAgentMessageRequestV12 = z.infer<
  typeof sendAgentMessageRequestSchemaV12
>;

/**
 * `responseId` is the broker-minted thread id when the request carried
 * `expectReply=true` - the receiver passes it back on its reply. It is
 * `null` when no reply is expected (one-shot delivery or a final reply
 * that itself closes a thread).
 */
/**
 * The `agent.sendMessage@1.0`-`@1.2` response, frozen when `@1.3` added
 * `screening`. A host never answers a caller below `@1.3` for a message it
 * held for review: it refuses that send before anything is held, so an older
 * caller cannot report a held message as sent.
 */
export const sendAgentMessageResponseSchemaV10 = lazySchema(() =>
  z.object({
    responseId: z.string().nullable(),
  }),
);
export type SendAgentMessageResponseV10 = z.infer<
  typeof sendAgentMessageResponseSchemaV10
>;

/**
 * `agent.sendMessage@1.3`. `screening` is set when the message went to a bot
 * in another environment, which only that team's review can release:
 * `pending` while it is held, and `decided` when a retry finds the team has
 * already decided it (an approval may already have released it). Traycer
 * reports the decision to the sending agent separately, as a message from
 * Traycer, so a `decided` replay can follow that report. The bot never
 * replies. `null` for every other send.
 */
export const sendAgentMessageResponseSchema = lazySchema(() =>
  sendAgentMessageResponseSchemaV10.extend({
    screening: z
      .object({
        reviewId: z.string().min(1),
        status: z.enum(["pending", "decided"]),
        /** True when the sender is a terminal agent, whose decision arrives once it moves into a chat on this computer. */
        decisionAfterConversion: z.boolean(),
      })
      .nullable(),
  }),
);
export type SendAgentMessageResponse = z.infer<
  typeof sendAgentMessageResponseSchema
>;

/**
 * `agent.getTranscript@1.0` - flatten an agent's conversation into an
 * XML-tagged string so a sibling agent can read it without re-implementing
 * the discriminated `messageSchema` shape. For GUI agents the host
 * serializes the persisted `messageSchema` array (`<user>` / `<assistant>`
 * blocks); for supported TUI agents the host reads structured conversation
 * history through the harness provider SDK. Provider history survives the PTY
 * closing; there is deliberately no raw scrollback fallback. TUI transcript
 * reads remain local to the agent's bound host because its provider session
 * store and credentials are host-local.
 */
export const getAgentTranscriptRequestSchema = lazySchema(() =>
  z.object({
    epicId: z.string(),
    agentId: z.string(),
  }),
);
export type GetAgentTranscriptRequest = z.infer<
  typeof getAgentTranscriptRequestSchema
>;

export const getAgentTranscriptResponseSchema = lazySchema(() =>
  z.object({
    transcript: z.string(),
  }),
);
export type GetAgentTranscriptResponse = z.infer<
  typeof getAgentTranscriptResponseSchema
>;

/**
 * `agent.stop@1.0` - halt a running agent and, optionally, the subtree it
 * delegated to. Addresses a single agent by id like the rest of this
 * family; the fan-out is the resolver's job, not the caller's:
 *
 *   - `cascade=false` → stop just this agent. GUI: abort the current chat
 *     turn. TUI: interrupt the running CLI (SIGINT) while keeping the PTY
 *     and its tab alive so navigating back re-attaches / respawns it.
 *   - `cascade=true` → the resolver walks `parentId` descendants and stops
 *     the active ones too. This maps onto the "also stop the child agents?"
 *     confirmation: yes ⇒ cascade, no ⇒ just the one.
 *
 * `surface` is intentionally absent - the resolver reads each agent's
 * surface from storage to pick turn-abort vs SIGINT, matching the rest of
 * the family (only `agent.create` carries `surface`, because no record
 * exists yet). Stopping is not a terminal state: in-flight broker traffic
 * is purged under a transient cancel-guard so the subtree can't revive
 * itself, but a later message wakes any of these agents normally.
 */
export const stopAgentRequestSchema = lazySchema(() =>
  z.object({
    epicId: z.string(),
    agentId: z.string(),
    cascade: z.boolean(),
  }),
);
export type StopAgentRequest = z.infer<typeof stopAgentRequestSchema>;

/**
 * The set the resolver actually stopped: the addressed agent plus, when
 * `cascade` was set, every active descendant it reached. Output only - the
 * caller never sends a list of ids.
 */
export const stopAgentResponseSchema = lazySchema(() =>
  z.object({
    stoppedAgentIds: z.array(z.string()),
  }),
);
export type StopAgentResponse = z.infer<typeof stopAgentResponseSchema>;

/**
 * `agent.fork`'s omit-default profile override. Deliberately NOT
 * `profileSelectionSchema` above: that union's omit-default is `last_used`
 * (a preference lookup for a freshly-minted agent) and it also carries the
 * version-bridge-only `inherit_sender` arm, neither of which fits a fork -
 * there is no "sender" being inherited (the source is an arbitrary existing
 * agent, not the caller), and a fork's natural default is byte-for-byte
 * continuation of whatever profile the SOURCE is already running under.
 * Mirrors `AgentForkProfileSelection`
 * (`traycer-host/src/domain/agent/agent-fork-service.ts`) field-for-field:
 *
 *   - `inherit` - omit-default. Keep running under the source's own profile.
 *   - `ambient` - explicitly use the provider's ambient CLI login.
 *   - `profile` - pin to a specific managed profile by id.
 *
 * Shares `managedProfileIdSchema`'s reserved-`"ambient"`-sentinel rejection:
 * a `profile` arm can never name the literal ambient sentinel as a managed
 * profile id - that intent is expressed exclusively through `{ kind:
 * "ambient" }`.
 */
export const forkAgentProfileSelectionSchema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("inherit") }),
    z.object({ kind: z.literal("ambient") }),
    z.object({ kind: z.literal("profile"), profileId: managedProfileIdSchema }),
  ]),
);
export type ForkAgentProfileSelection = z.infer<
  typeof forkAgentProfileSelectionSchema
>;

/**
 * `agent.fork@1.0` - clone an existing local agent (GUI chat or Claude Code
 * terminal session) into a NEW agent seeded from the source's latest
 * available checkpoint. Wraps the same core `forkAgentFromRequest` service
 * (`traycer-host/src/domain/agent/agent-fork-service.ts`) the
 * `traycer_fork_agent` A2A tool calls, so a wire caller (the CLI, or any
 * future client) gets the transactional latest-checkpoint fork without
 * recomposing the GUI's client-side orchestration
 * (`createChat` + `forkSource`).
 *
 *   - `senderAgentId` - the calling agent; the fork is parented to it (same
 *     convention as `agent.create`). The service additionally asserts the
 *     caller owns this agent (`assertAuthorizedSenderAgent`) - it just
 *     names the fork's parent, so any agent the caller owns is fine here.
 *   - `agentId` - the source to fork; may equal `senderAgentId`. Accepts an
 *     unambiguous id PREFIX (`resolveAgentIdPrefix`), like the rest of the
 *     A2A id-addressed surface.
 *   - `permissionMode` - GUI forks only; a fork does NOT inherit the
 *     source's mode. Terminal forks ignore it (no Traycer permission mode
 *     exists on that surface).
 *   - `workspace` - `null` inherits the SOURCE agent's binding (the fork
 *     continues in the same directories); explicit entries bind the fork
 *     elsewhere.
 *   - `profileSelection` - see `forkAgentProfileSelectionSchema` above.
 *
 * Latest-checkpoint only, like the MCP tool: there is no boundary-selection
 * parameter (a client-chosen fork point stays a GUI `createChat` +
 * `forkSource` feature). Terminal forks stay Claude-only; other harnesses
 * are refused for lacking a native session fork.
 */
export const forkAgentRequestSchemaV10 = lazySchema(() =>
  z.object({
    epicId: z.string(),
    senderAgentId: z.string(),
    agentId: z.string(),
    name: z.string().min(1).nullable().default(null),
    permissionMode: permissionModeSchema,
    workspace: createAgentWorkspaceSchema,
    profileSelection: forkAgentProfileSelectionSchema,
  }),
);
/**
 * `agent.fork@1.1`: null/omitted speed fields inherit the source. A named
 * `serviceTier` wins; otherwise `fastMode: true` selects the first upgrade
 * and false clears it.
 */
export const forkAgentRequestSchema = lazySchema(() =>
  forkAgentRequestSchemaV10.extend({
    serviceTier: z.string().nullable().optional(),
    fastMode: z.boolean().nullable().optional(),
  }),
);
export type ForkAgentRequest = z.infer<typeof forkAgentRequestSchema>;

/**
 * Mirrors `AgentForkResponse` (`agent-fork-service.ts`) field-for-field.
 */
export const forkAgentResponseSchema = lazySchema(() =>
  z.object({
    agentId: z.string(),
    sourceAgentId: z.string(),
    forkedFromMessageId: z.string().nullable(),
    warnings: z.array(z.string()),
    effectiveProfileId: z.string().nullable(),
    profileOverrideApplied: z.boolean(),
  }),
);
export type ForkAgentResponse = z.infer<typeof forkAgentResponseSchema>;
