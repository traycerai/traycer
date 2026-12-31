import { z } from "zod";
import {
  guiHarnessIdSchema,
  guiHarnessIdSchemaV10,
  guiHarnessIdSchemaV20,
  guiHarnessIdSchemaV30,
  guiHarnessIdSchemaV40,
  guiHarnessIdSchemaV50,
  guiHarnessIdSchemaV60,
  guiHarnessIdSchemaV70,
  guiHarnessIdSchemaV80,
  guiHarnessIdSchemaV90,
} from "@traycer/protocol/host/agent/shared";
import { PROVIDER_AUTH_STATUS_SCHEMA } from "@traycer/protocol/host/provider-schemas";
import { opencodeLineSchema } from "@traycer/protocol/common/opencode-line";
import {
  ALL_PERMISSION_MODES,
  ALL_PERMISSION_MODES_PRE_AUTO,
  permissionModeSchema,
  permissionModeSchemaPreAuto,
} from "@traycer/protocol/persistence/epic/foundation";
import {
  planSourceSchema,
  planStatusSchema,
} from "@traycer/protocol/persistence/epic/content-blocks";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";

// ─── Catalog rows (per-surface) ───────────────────────────────────────────
//
// Each surface has its own listHarnesses RPC that returns harnesses
// installed/available for that surface. The id is narrowed to the surface's
// enum so the renderer never has to widen.

// The surfaces a harness can run on. `"gui"` is the host-driven chat tab;
// `"tui"` is the PTY terminal-agent tab. Each adapter declares the surfaces it
// implements, and `listGuiHarnesses` reports them so the renderer can show the
// terminal-agent launcher only for harnesses that actually support it.
export const harnessSurfaceSchema = lazySchema(() => z.enum(["gui", "tui"]));
export type HarnessSurface = z.infer<typeof harnessSurfaceSchema>;

// A remedy classified at the failing availability probe, never inferred from
// the provider id or its ability to accept an API key. OpenRouter and Hugging
// Face can fail either their key check or their shared CLI resolution.
export const guiHarnessUnavailableReasonSchema = lazySchema(() =>
  z.enum([
    "missing-binary",
    "missing-credential",
    "external-cli-required",
    "other",
  ]),
);
export type GuiHarnessUnavailableReason = z.infer<
  typeof guiHarnessUnavailableReasonSchema
>;

// Legacy sandbox authentication modes retained for released 10.1 peers.
// Current hosts omit this field and report harness availability through
// the same discovery and credential checks on sandboxes and computers.
export const guiHarnessSandboxCredentialModeSchema = lazySchema(() =>
  z.enum(["placeholder", "process-scoped", "unsupported"]),
);
export type GuiHarnessSandboxCredentialMode = z.infer<
  typeof guiHarnessSandboxCredentialModeSchema
>;

export const guiHarnessOptionSchema = lazySchema(() =>
  z.object({
    id: guiHarnessIdSchema,
    label: z.string(),
    // Controls whether the harness is included in downstream filtering and shown
    // in the CLI. This is distinct from `available` and `availabilityPending`,
    // which describe the current host-side availability probe state.
    enabled: z.boolean().default(true),
    available: z.boolean(),
    error: z.string().nullable(),
    // Added on 9.1. Older hosts carry no reason; their
    // 9.0 -> 9.1 bridge fills null without guessing from free-text `error`.
    // Optional for pre-field 9.1 hosts; unknown future reasons degrade to
    // `other` instead of rejecting the entire catalog. `other` is an explicit
    // verdict that neither a key nor an install CTA is known to fix the error.
    unavailableReason: guiHarnessUnavailableReasonSchema
      .nullable()
      .optional()
      .catch("other"),
    modes: z.array(harnessSurfaceSchema),
    // True when this (enabled) harness authenticates with an API key. The
    // renderer keeps such a provider visible in the picker even while
    // `available` is false, so a missing key surfaces an "add your API key" CTA
    // instead of hiding the provider. Disabled providers report `false` and stay
    // hidden like any other.
    requiresApiKey: z.boolean(),
    // Permission modes this harness honors. The renderer disables (and tooltips)
    // any PermissionsPicker option not listed here so users can't select a mode
    // the harness silently ignores (Cursor, for example, currently runs only in
    // "full_access"). The default uses the shared `ALL_PERMISSION_MODES` const
    // for protocol skew with older hosts; the host-side runtime also
    // validates `permissionMode` against `adapter.supportedPermissionModes`
    // (`HarnessRuntime.run`), so even when an old-host response hits the
    // default and the renderer enables a mode the harness wouldn't actually
    // honor, the host refuses the call rather than silently ignoring it.
    supportedPermissionModes: z
      .array(permissionModeSchema)
      .default([...ALL_PERMISSION_MODES]),
    // Whether this harness has a provider-native auto-mode classifier Traycer can
    // delegate to instead of running its own judge. Drives the visibility of the
    // per-provider "Auto mode judge" row in Providers › General - a switch with
    // one option is not a switch, so the row exists only for a `true` row.
    //
    // `.default(false)` rather than `.optional()`: an old host omits the key and
    // "this host told me nothing" and "this harness has no native judge" want the
    // same treatment here (hide the row), unlike `authStatus`, whose absent and
    // no-verdict cases genuinely differ. Rides the same minor as `auto` itself,
    // so a peer that can see this field can also spell the mode it describes.
    nativeAutoJudge: z.boolean().default(false),
    // The model Traycer's judge runs on when Automatic falls back to this
    // harness: the adapter's cheapest model that can run a tool-less judge.
    // Absent (or `null`) means "use this row's default model"; an adapter with
    // no cheaper tier leaves it absent, so the conversation's own model judges
    // it and no new pocket opens.
    //
    // A new KEY on `agent.gui.listHarnesses@9.2`. The frozen 9.1 row strips it
    // on the within-major re-parse, so no emission gate is needed (the
    // `providers.list@9.2` precedent). `.optional()` rather than defaulted:
    // absent must stay absent so it is not required on OUTPUT, which keeps it
    // out of every row construction site that has no judge model to name.
    judgeDefaultModel: z.string().nullable().optional(),
    // True while the host's availability probe for this harness is still running
    // in the background (e.g. the cold interactive-shell PATH probe). The client
    // re-fetches until it flips false.
    //
    // `available` carries the LAST SETTLED verdict while a probe re-runs, so a
    // harness whose host-side availability cache merely lapsed stays
    // `available: true` and the client keeps serving the catalog it already has -
    // pending is a background refresh, not a reason to retire a known-good model
    // list. A harness the host has never settled a verdict for reports
    // `available: false`, so an old app that doesn't understand this field errs on
    // the side of hiding an unproven harness and retrying via its normal
    // unavailable backoff. `.catch(false)` tolerates old host builds that omit the
    // field.
    availabilityPending: z.boolean().catch(false),
    // The provider auth verdict for this harness, carried ON THE CATALOG ROW so
    // the picker classifies a signed-out provider from the same fetch that
    // renders it, instead of joining against a separately-timed `providers.list`
    // query (which is why a re-auth-needed provider could render as a normal,
    // sendable row for up to that query's staleness window).
    //
    // Reuses `providers.list`'s auth-status enum so both surfaces classify off
    // one vocabulary. Consumers must keep the send gate's DEFINITIVE-only
    // reading - only `unauthenticated` is a signed-out verdict; `unknown` /
    // `unavailable` are read errors that fail OPEN, because dimming a working
    // provider over a transient read error is the worse mistake.
    //
    // PRESENTATION ONLY. This field must never feed row VISIBILITY or the
    // `enabled` flag: what the picker shows is the user's sticky choice, full
    // stop. A verdict that lands a few seconds after first paint may DIM a row;
    // it may never add or remove one, which is the mid-session movement this
    // catalog is deliberately free of.
    //
    // `.optional()` rather than a default: an old host omits the key entirely
    // and the client falls back to its `providers.list`-derived classification,
    // so absent and "no verdict" stay distinguishable.
    //
    // `.catch(undefined)` is the separate guard for a value that is PRESENT but
    // from a newer host's wider enum: without it one unrecognized member fails
    // the entire `listHarnesses` response and the picker loses every harness,
    // rather than this one field. Falling back to `undefined` puts the client on
    // the old-host path it already supports. See the fuller note on the same pair
    // in `provider-schemas.ts`.
    authStatus: PROVIDER_AUTH_STATUS_SCHEMA.optional().catch(undefined),
    // Legacy sandbox authentication mode. Current hosts omit it.
    //
    // Two new KEYS on `agent.gui.listHarnesses@10.1`. The frozen 10.0 row
    // strips them on the within-major re-parse, so no emission gate is needed
    // (the 9.2 `judgeDefaultModel` precedent). `.optional()` rather than
    // defaulted, for the reason that one is: absent must stay absent so the
    // keys are not required on OUTPUT at every row construction site.
    //
    // `.catch(null)` is the guard `unavailableReason` and `authStatus` carry: a
    // mode from a newer host's wider enum reads as "told nothing" instead of
    // failing the whole catalog.
    sandboxCredentialMode: guiHarnessSandboxCredentialModeSchema
      .nullable()
      .optional()
      .catch(null),
    // Legacy host detail for the `unsupported` mode.
    sandboxCredentialNote: z.string().nullable().optional(),
    // `false`: this host never runs its Auto judge on this harness, so the
    // judge's picker leaves the row out. It says nothing about chats, which run
    // on the harness as before. Absent reads as `true`: an older host names no
    // such harness.
    //
    // A new KEY on `agent.gui.listHarnesses@10.2`, stripped for a 10.1 peer by
    // the within-major re-parse, and `.optional()` for the reason
    // `judgeDefaultModel` is.
    canJudge: z.boolean().optional(),
  }),
);
export type GuiHarnessOption = z.infer<typeof guiHarnessOptionSchema>;

// ─── GUI catalog: models + commands ──────────────────────────────────────
//
// Models and slash-commands are GUI-only concerns: a TUI agent receives
// model selection through its own CLI flag and discovers commands from the
// CLI's runtime, so the host never enumerates them.

export const agentReasoningEffortOptionSchema = lazySchema(() =>
  z.object({
    id: z.string(),
    label: z.string(),
    description: z.string().nullable(),
  }),
);
export type AgentReasoningEffortOption = z.infer<
  typeof agentReasoningEffortOptionSchema
>;

// A discrete service/speed tier advertised by a harness model - e.g. Codex
// exposes `{ id: "default" | "fast" | "priority" | ... }` per model via
// `model/list`. Surfaced in the GUI as a "Speed" picker; the chosen id is
// forwarded to the harness when the chat starts.
export const agentServiceTierOptionSchema = lazySchema(() =>
  z.object({
    id: z.string(),
    label: z.string(),
    description: z.string().nullable(),
  }),
);
export type AgentServiceTierOption = z.infer<
  typeof agentServiceTierOptionSchema
>;

// Narrow, forward-compatible capabilities a model advertises beyond its core
// text loop. Not a wire-schema change: `guiAgentModelOptionSchema.metadata`
// stays the open `Record<string, unknown>` it always was, and this is a
// zod shape consumers use to narrow `metadata.capabilities` through a shared
// type instead of ad hoc casts. Do not reuse `supportsImages`/
// `inputModalities`/`vision`/`supportsImageAttachments` for
// `imageGeneration` - those describe image *input*, not generation.
export const guiAgentModelCapabilitiesSchema = lazySchema(() =>
  z.object({
    // Absent/undefined means false - only Codex (via `parseCodexModel`) derives
    // this today; every other bundled harness emits no `capabilities` at all.
    imageGeneration: z.boolean().default(false),
  }),
);
export type GuiAgentModelCapabilities = z.infer<
  typeof guiAgentModelCapabilitiesSchema
>;

// Narrow Cursor's Max Mode catalog metadata without changing the open
// `guiAgentModelOptionSchema.metadata` wire field. Unknown fields are stripped
// so an older GUI can still read the known selection keys from a newer host.
export const guiAgentModelMaxModeSchema = lazySchema(() =>
  z.object({
    chat: z.array(
      z.object({ reasoningEffort: z.string().nullable(), fast: z.boolean() }),
    ),
    judge: z.array(z.object({ reasoningEffort: z.string().nullable() })),
    fastServiceTierId: z.string().nullable(),
  }),
);
export type GuiAgentModelMaxMode = z.infer<typeof guiAgentModelMaxModeSchema>;

export const guiAgentModelOptionSchema = lazySchema(() =>
  z.object({
    harnessId: guiHarnessIdSchema,
    slug: z.string(),
    label: z.string(),
    description: z.string().nullable(),
    // No `isDefault`: there's no "default model" concept. Adapters return their
    // recommended/preferred model first, and the renderer preselects that first
    // entry as a concrete slug.
    contextWindow: z.number().nullable(),
    maxOutputTokens: z.number().nullable(),
    defaultReasoningEffort: z.string().nullable(),
    supportedReasoningEfforts: z.array(agentReasoningEffortOptionSchema),
    // Defaults so an older host that hasn't shipped these fields yet still
    // parses cleanly on the renderer (matches `.default(null)` on persistence-
    // side ChatRunSettings.serviceTier - same protocol-skew rationale).
    defaultServiceTier: z.string().nullable().default(null),
    supportedServiceTiers: z.array(agentServiceTierOptionSchema).default([]),
    // Human-readable sunset notice for a model an adapter is keeping around only
    // for backward compatibility with sessions/integrations still pinned to it
    // (currently only the Traycer harness's catalog uses this - see
    // SONNET_4_6_SUNSET_DATE in traycer-server's inference catalog). `.optional()`
    // rather than `.default(null)` like the service-tier fields above: this is a
    // Traycer-catalog-specific concept, so making it required would force every
    // other adapter (Claude, Codex, OpenCode, Cursor, ...) to explicitly null it
    // out for a field that will never apply to them. Absent and `null` are
    // treated identically downstream, so an older host that hasn't shipped this
    // field - or any adapter that never will - degrades cleanly to "not
    // deprecated" instead of failing to parse.
    deprecationNotice: z.string().nullable().optional(),
    metadata: z.record(z.string(), z.unknown()),
  }),
);
export type GuiAgentModelOption = z.infer<typeof guiAgentModelOptionSchema>;

export const agentCommandKindSchema = lazySchema(() =>
  z.enum(["slash-command", "skill"]),
);
export type AgentCommandKind = z.infer<typeof agentCommandKindSchema>;

export const guiAgentCommandOptionSchema = lazySchema(() =>
  z.object({
    harnessId: guiHarnessIdSchema,
    name: z.string(),
    description: z.string(),
    argumentHint: z.string().nullable(),
    kind: agentCommandKindSchema,
    metadata: z.record(z.string(), z.unknown()),
  }),
);
export type GuiAgentCommandOption = z.infer<typeof guiAgentCommandOptionSchema>;

// ─── `agent.gui.listHarnesses` / `agent.gui.listModels` /
// `agent.gui.listCommands` ───────────────────────────────────────────────

export const listGuiHarnessesRequestSchema = lazySchema(() => z.object({}));
export type ListGuiHarnessesRequest = z.infer<
  typeof listGuiHarnessesRequestSchema
>;

export const listGuiHarnessesResponseSchema = lazySchema(() =>
  z.object({
    harnesses: z.array(guiHarnessOptionSchema),
  }),
);

// ── Frozen protocol-v1.0 catalog row + response ────────────────────────────
// A v1.0 client predates the ACP GUI harnesses; the v2.0 line of
// `agent.gui.listHarnesses` adds them, and the v2→v1 downgrade bridge filters
// them out for v1.0 callers so their strict decode never sees a value it can't
// parse.
//
// The row body is pinned to exactly what host-v1.0.0 shipped (verified against
// the released-baseline surface the compat gate dumps from the tag): no
// `enabled` (#178), no `availabilityPending` (#147). Both formally enter the
// major-2 line via the 2.0→2.1 minor and the 1.0→2.0 upgrade's
// `availabilityPending` fill. Do not add fields here - this line is released
// and immutable; new fields ship on a new minor of the live line.
export const guiHarnessOptionSchemaV10 = lazySchema(() =>
  z.object({
    id: guiHarnessIdSchemaV10,
    label: z.string(),
    available: z.boolean(),
    error: z.string().nullable(),
    modes: z.array(harnessSurfaceSchema),
    requiresApiKey: z.boolean(),
    supportedPermissionModes: z
      .array(permissionModeSchemaPreAuto)
      .default([...ALL_PERMISSION_MODES_PRE_AUTO]),
  }),
);
export const listGuiHarnessesResponseSchemaV10 = lazySchema(() =>
  z.object({
    harnesses: z.array(guiHarnessOptionSchemaV10),
  }),
);

// ── Frozen protocol-v2.0 catalog row + response (before Amp) ────────────────
// v2.0 shipped without Amp; the v3.0 line of `agent.gui.listHarnesses` adds
// it, and the v3→v2 downgrade bridge filters it out for already-shipped v2.0
// callers so their strict decode never sees a value it can't parse.
//
// The row body is pinned to exactly what the v1.1.0–v1.1.2 releases shipped
// on this line: `availabilityPending` (#147) but no `enabled` (#178).
// `enabled` formally enters major 2 with the 2.1 minor below, whose upgrade
// fills the pre-feature default. Do not add fields here - this line is
// released and immutable.
export const guiHarnessOptionSchemaV20 = lazySchema(() =>
  guiHarnessOptionSchemaV10.extend({
    id: guiHarnessIdSchemaV20,
    availabilityPending: z.boolean().catch(false),
  }),
);
export const listGuiHarnessesResponseSchemaV20 = lazySchema(() =>
  z.object({
    harnesses: z.array(guiHarnessOptionSchemaV20),
  }),
);

// ── Frozen catalog row BODY for every line from 2.1 through 7.0 ────────────
//
// Every one of those lines used to be spelled `guiHarnessOptionSchema.extend({
// id: <pinned enum> })`, i.e. a pinned id over the LIVE body. That pins only
// half a row: the id could not drift, but a field added to the live body
// widened all six SHIPPED lines at once. `authStatus` was the first field to
// actually test that, so the body is hand-frozen here and the released lines
// below now differ from one another ONLY by their id enum - which is what
// their comments always claimed.
//
// Byte-identical to the live body at the freeze cut, so the committed
// `frozen-catalog-lines` snapshots for 2.1-6.0 are unchanged by the freeze.
// Do NOT add fields here; add them to `guiHarnessOptionSchema` above, which
// only the head line binds.
//
// `supportedPermissionModes` is pinned to the pre-`auto` enum for exactly the
// reason the id enums on these lines are pinned: this array is a RESPONSE slot,
// and a within-major re-parse rejects an unknown enum member rather than
// stripping it, so one `auto` entry would fail the entire `listHarnesses`
// response and empty a shipped peer's picker. Its `.default(...)` is pinned
// with it - a default is filled without re-validation, so a live default would
// smuggle the value past the frozen enum.
const guiHarnessOptionBaseShapeV70 = {
  label: lazySchema(() => z.string()),
  enabled: lazySchema(() => z.boolean().default(true)),
  available: lazySchema(() => z.boolean()),
  error: lazySchema(() => z.string().nullable()),
  modes: lazySchema(() => z.array(harnessSurfaceSchema)),
  requiresApiKey: lazySchema(() => z.boolean()),
  supportedPermissionModes: lazySchema(() =>
    z
      .array(permissionModeSchemaPreAuto)
      .default([...ALL_PERMISSION_MODES_PRE_AUTO]),
  ),
  availabilityPending: lazySchema(() => z.boolean().catch(false)),
};

// ── Protocol-v2.1 catalog row + response ────────────────────────────────────
// 2.1 is where `enabled` (#178) formally enters the major-2 line: the released
// 2.0 shape above is frozen without it, and the 2.0→2.1 upgrade fills the
// "old host never had this feature" default (`enabled: true` - a host that
// predates the flag only lists harnesses it considers usable).
export const guiHarnessOptionSchemaV21 = lazySchema(() =>
  z.object({
    id: guiHarnessIdSchemaV20,
    ...guiHarnessOptionBaseShapeV70,
  }),
);
export const listGuiHarnessesResponseSchemaV21 = lazySchema(() =>
  z.object({
    harnesses: z.array(guiHarnessOptionSchemaV21),
  }),
);

// ── Frozen protocol-v3.0 catalog row + response (with Amp, before Devin/Pi) ─
// v3.0 shipped with Amp; the v4.0 line of `agent.gui.listHarnesses` adds
// Devin/Pi, and the v4→v3 downgrade bridge filters them out for already-
// shipped v3.0 callers so their strict decode never sees a value it can't
// parse.
export const guiHarnessOptionSchemaV30 = lazySchema(() =>
  z.object({
    id: guiHarnessIdSchemaV30,
    ...guiHarnessOptionBaseShapeV70,
  }),
);
export const listGuiHarnessesResponseSchemaV30 = lazySchema(() =>
  z.object({
    harnesses: z.array(guiHarnessOptionSchemaV30),
  }),
);

// ── Frozen protocol-v4.0 catalog row + response (with Devin/Pi, before ──────
// Hermes). v4.0 shipped with Devin/Pi; the v5.0 line of
// `agent.gui.listHarnesses` adds Hermes, and the v5→v4 downgrade bridge
// filters it out for already-shipped v4.0 callers so their strict decode
// never sees a value it can't parse.
export const guiHarnessOptionSchemaV40 = lazySchema(() =>
  z.object({
    id: guiHarnessIdSchemaV40,
    ...guiHarnessOptionBaseShapeV70,
  }),
);
export const listGuiHarnessesResponseSchemaV40 = lazySchema(() =>
  z.object({
    harnesses: z.array(guiHarnessOptionSchemaV40),
  }),
);

// ── Frozen protocol-v5.0 catalog row + response (with Hermes, before omp) ───
// v5.0 shipped with Hermes in `cli-v1.1.8` / `host-v1.1.8` (both tagged
// 2026-07-25); the v6.0 line of `agent.gui.listHarnesses` adds omp, and the
// v6→v5 downgrade bridge filters it out for already-shipped v5.0 callers so
// their strict decode never sees a value it can't parse.
//
// The row body is the hand-frozen `guiHarnessOptionBaseShapeV70` shared by
// every line from 2.1 up: these lines differ only by the id enum - verified
// against the `cli-v1.1.8` tree, where this whole file is byte-identical to
// HEAD. It used to reuse the LIVE row, which pinned the id but left the body
// tracking live; see that shape's comment.
export const guiHarnessOptionSchemaV50 = lazySchema(() =>
  z.object({
    id: guiHarnessIdSchemaV50,
    ...guiHarnessOptionBaseShapeV70,
  }),
);
export const listGuiHarnessesResponseSchemaV50 = lazySchema(() =>
  z.object({
    harnesses: z.array(guiHarnessOptionSchemaV50),
  }),
);

// ── Frozen protocol-v6.0 catalog row + response (with omp, pre-Hugging Face) ─
// v6.0 shipped with omp in `cli-v1.1.9` / `host-v1.1.9` (both tagged
// 2026-07-29); the v7.0 line of `agent.gui.listHarnesses` adds Hugging Face,
// and the v7→v6 downgrade bridge filters it out for already-shipped v6.0
// callers so their strict decode never sees a value it can't parse.
//
// The row body is the hand-frozen `guiHarnessOptionBaseShapeV70` for the same
// reason `guiHarnessOptionSchemaV50` uses it - the two lines differ only by
// the id enum, verified against the `cli-v1.1.9` tree, where this whole file
// is byte-identical to HEAD.
export const guiHarnessOptionSchemaV60 = lazySchema(() =>
  z.object({
    id: guiHarnessIdSchemaV60,
    ...guiHarnessOptionBaseShapeV70,
  }),
);
export const listGuiHarnessesResponseSchemaV60 = lazySchema(() =>
  z.object({
    harnesses: z.array(guiHarnessOptionSchemaV60),
  }),
);

// ── Frozen protocol-v7.0 catalog row + response (pre-`authStatus`) ─────────
// v7.0 shipped Hugging Face and, in `cli-v1.2.0-rc.1` / `host-v1.2.0-rc.1`
// (both tagged 2026-08-19), shipped to real peers. v7.1 adds `authStatus` to
// the live row, so v7.0 stops being the head line here and is frozen at what
// those rc peers negotiate: a 7.0 caller receives the row without that key,
// re-parsed through this shape by the contract.
//
// This freeze is why the new field rides a MINOR rather than widening 7.0 in
// place, which is what `registry.ts`'s "an unreleased line widens in place"
// note would otherwise license (rc tags are outside `support-floor.json`'s
// protected set). Two different shapes under one version number are
// undetectable by negotiation, and these schemas strict-parse - an rc peer at
// 7.0 handed a 7.1 key can reject the response outright. Negotiating 7.1 and
// letting the downgrade strip the key is the honest wire.
export const guiHarnessOptionSchemaV70 = lazySchema(() =>
  z.object({
    id: guiHarnessIdSchemaV70,
    ...guiHarnessOptionBaseShapeV70,
  }),
);
export const listGuiHarnessesResponseSchemaV70 = lazySchema(() =>
  z.object({
    harnesses: z.array(guiHarnessOptionSchemaV70),
  }),
);
export type ListGuiHarnessesResponseV70 = z.infer<
  typeof listGuiHarnessesResponseSchemaV70
>;

// ── Frozen protocol-v7.1 catalog row + response (pre-Reasonix) ─────────────
// 7.1 is where `authStatus` formally enters the major-7 line.
// It is frozen here at the v7.0 ID SET even though no tag has shipped 7.1 yet,
// which is the part worth stating: a minor may not GROW A RESPONSE ENUM over
// its predecessor (`versioned-rpc.ts`'s projection-feasibility check refuses
// it), and 7.0 IS released, so no minor of major 7 can ever carry a harness id
// 7.0 does not. Reasonix therefore opens 8.0 rather than riding 7.1, exactly as
// it would if 7.1 were released.
//
// That refusal is the whole safety property here. A 7.0 peer receives a 7.1
// response through a within-major re-parse, which STRIPS unknown keys but
// REJECTS an unknown enum value - so a Reasonix row on 7.1 would not degrade,
// it would fail the entire `listHarnesses` response and empty that peer's
// picker. Only a cross-major bridge can filter rows.
//
// Do NOT add fields or ids here; add fields to `guiHarnessOptionSchema` above,
// which only v8.0 (the head line) binds.
const guiHarnessOptionBaseShapeV71 = {
  ...guiHarnessOptionBaseShapeV70,
  authStatus: lazySchema(() =>
    PROVIDER_AUTH_STATUS_SCHEMA.optional().catch(undefined),
  ),
};

export const guiHarnessOptionSchemaV71 = lazySchema(() =>
  z.object({
    id: guiHarnessIdSchemaV70,
    ...guiHarnessOptionBaseShapeV71,
  }),
);
export const listGuiHarnessesResponseSchemaV71 = lazySchema(() =>
  z.object({
    harnesses: z.array(guiHarnessOptionSchemaV71),
  }),
);
export type ListGuiHarnessesResponseV71 = z.infer<
  typeof listGuiHarnessesResponseSchemaV71
>;

// ── Frozen protocol-v8.0 catalog row + response ────────────────────────────
// v8.0 shipped in `cli-v1.3.0` / `host-v1.3.0`, which was cut from a branch
// that predates Antigravity. Until now v8.0 bound the LIVE row, on the (then
// true) reading that it was the unreleased head line - so the id added to the
// live enum afterwards silently widened a line already in the field.
//
// The BODY is `guiHarnessOptionBaseShapeV71`, not the live row: that shape is
// byte-identical to the live body at this cut, and binding it here is what
// keeps v8.0 from drifting the next time a field is added above - the exact
// half-frozen row the V70 note describes. Do NOT add fields or ids here; add
// fields to `guiHarnessOptionSchema`, which only v9.0 (the head line) binds.
export const guiHarnessOptionSchemaV80 = lazySchema(() =>
  z.object({
    id: guiHarnessIdSchemaV80,
    ...guiHarnessOptionBaseShapeV71,
  }),
);
export const listGuiHarnessesResponseSchemaV80 = lazySchema(() =>
  z.object({
    harnesses: z.array(guiHarnessOptionSchemaV80),
  }),
);
export type ListGuiHarnessesResponseV80 = z.infer<
  typeof listGuiHarnessesResponseSchemaV80
>;

// ── Frozen protocol-v9.0 catalog row + response (pre-`auto`) ───────────────
// 9.0 is the Antigravity line: the live id enum over the hand-frozen 7.1 body.
// It stopped being the head line when 9.1 opened for the `auto` permission mode
// and the `nativeAutoJudge` row field, and is frozen here the way 8.0 was
// frozen when 9.0 opened - same response, same reason. (This freeze was
// authored against 8.0 and moved up one major on the merge to main, which had
// opened 9.0 for Antigravity in the meantime.)
//
// The delta 9.1 carries is of BOTH kinds, and they degrade differently for a
// 9.0 peer, which is why the freeze has to be explicit rather than implied:
// `nativeAutoJudge` is a new KEY, and a within-major re-parse strips it for
// free; `auto` in `supportedPermissionModes` is a new ENUM MEMBER, and the same
// re-parse REJECTS it - the whole response, not the field. So 9.1 declares
// `responseGrowthProjectionGated` in the registry and the host filters the mode
// out of what it serves a 9.0 peer. Nothing here degrades that automatically.
//
// The id enum was LIVE here until `1.5.0` shipped major 9: 9.0 is the line
// Antigravity rides, so it tracked the enum that carried it. It is pinned to
// `guiHarnessIdSchemaV90` now - the twenty-one ids that release shipped - and
// major 10 carries the ids added since.
//
// Do NOT add fields, modes or ids here; add them to `guiHarnessOptionSchema`
// above, which only the head line (10.2 today) binds.
export const guiHarnessOptionSchemaV90 = lazySchema(() =>
  z.object({
    id: guiHarnessIdSchemaV90,
    ...guiHarnessOptionBaseShapeV71,
  }),
);
export const listGuiHarnessesResponseSchemaV90 = lazySchema(() =>
  z.object({
    harnesses: z.array(guiHarnessOptionSchemaV90),
  }),
);
export type ListGuiHarnessesResponseV90 = z.infer<
  typeof listGuiHarnessesResponseSchemaV90
>;

// ── Frozen protocol-v9.1 catalog row + response (pre-`judgeDefaultModel`) ──
// 9.1 is the `auto` line, and it is RELEASED: `host-v1.3.2-staging.39` and
// every staging build since advertise it. 9.2 opens above it for the row's
// `judgeDefaultModel`, so 9.1 stops binding the live row here, the way 9.0
// did when 9.1 opened.
//
// A field-for-field hand copy of the live row at the cut, in the live key
// order, so the committed `frozen-catalog-lines` snapshot for 9.1 does not
// move with the freeze. It is deliberately not `guiHarnessOptionSchema.omit(...)`:
// a derived row keeps reading every live leaf, which is the half-freeze the V70
// note describes. The enums it reaches (the id, the permission modes, the
// unavailable reason, the auth status) are the same objects 9.1 bound before
// the freeze, which is exactly what 9.1 shipped - except the id, which is
// pinned to `guiHarnessIdSchemaV90` since `1.5.0` shipped major 9.
//
// Do NOT add fields or ids here; add them to `guiHarnessOptionSchema` above,
// which only the head line (10.2 today) binds.
export const guiHarnessOptionSchemaV91 = lazySchema(() =>
  z.object({
    id: guiHarnessIdSchemaV90,
    label: z.string(),
    enabled: z.boolean().default(true),
    available: z.boolean(),
    error: z.string().nullable(),
    unavailableReason: guiHarnessUnavailableReasonSchema
      .nullable()
      .optional()
      .catch("other"),
    modes: z.array(harnessSurfaceSchema),
    requiresApiKey: z.boolean(),
    supportedPermissionModes: z
      .array(permissionModeSchema)
      .default([...ALL_PERMISSION_MODES]),
    nativeAutoJudge: z.boolean().default(false),
    availabilityPending: z.boolean().catch(false),
    authStatus: PROVIDER_AUTH_STATUS_SCHEMA.optional().catch(undefined),
  }),
);
export type GuiHarnessOptionV91 = z.infer<typeof guiHarnessOptionSchemaV91>;
export const listGuiHarnessesResponseSchemaV91 = lazySchema(() =>
  z.object({
    harnesses: z.array(guiHarnessOptionSchemaV91),
  }),
);
export type ListGuiHarnessesResponseV91 = z.infer<
  typeof listGuiHarnessesResponseSchemaV91
>;

// ── Frozen protocol-v9.2 catalog row + response (pre-Command Code) ─────────
// 9.2 is the `judgeDefaultModel` line and the last minor of major 9. `1.5.0`
// shipped it, so it stops binding the live row here and major 10 opens above
// it for the harness ids added since.
//
// A field-for-field hand copy of the live row at the cut, in the live key
// order, for the reason 9.1's copy is one: a derived row keeps reading every
// live leaf. The id is `guiHarnessIdSchemaV90`, shared by all three minors -
// no minor of a major may grow a response enum over its predecessor.
//
// Do NOT add fields or ids here; add them to `guiHarnessOptionSchema` above,
// which only 10.2 (the head line) binds.
export const guiHarnessOptionSchemaV92 = lazySchema(() =>
  z.object({
    id: guiHarnessIdSchemaV90,
    label: z.string(),
    enabled: z.boolean().default(true),
    available: z.boolean(),
    error: z.string().nullable(),
    unavailableReason: guiHarnessUnavailableReasonSchema
      .nullable()
      .optional()
      .catch("other"),
    modes: z.array(harnessSurfaceSchema),
    requiresApiKey: z.boolean(),
    supportedPermissionModes: z
      .array(permissionModeSchema)
      .default([...ALL_PERMISSION_MODES]),
    nativeAutoJudge: z.boolean().default(false),
    judgeDefaultModel: z.string().nullable().optional(),
    availabilityPending: z.boolean().catch(false),
    authStatus: PROVIDER_AUTH_STATUS_SCHEMA.optional().catch(undefined),
  }),
);
export type GuiHarnessOptionV92 = z.infer<typeof guiHarnessOptionSchemaV92>;
export const listGuiHarnessesResponseSchemaV92 = lazySchema(() =>
  z.object({
    harnesses: z.array(guiHarnessOptionSchemaV92),
  }),
);
export type ListGuiHarnessesResponseV92 = z.infer<
  typeof listGuiHarnessesResponseSchemaV92
>;

// ── Frozen protocol-v10.0 catalog row + response (pre-sandbox-credentials) ──
// 10.0 is the Command Code line. `host-v1.5.1` shipped it, so it stops binding
// the live row here and 10.1 opens above it for `sandboxCredentialMode` and
// `sandboxCredentialNote`.
//
// A field-for-field hand copy of the live row at the cut, in the live key
// order, for the reason 9.1's and 9.2's copies are: a derived row keeps
// reading every live leaf. The id is the live `guiHarnessIdSchema`, shared
// with 10.1 - no minor of a major may grow a response enum over its
// predecessor, so the next id opens major 11 and freezes this one's id then,
// as `guiHarnessIdSchemaV90` was frozen for major 9.
//
// Do NOT add fields here; add them to `guiHarnessOptionSchema` above, which
// only 10.2 (the head line) binds.
export const guiHarnessOptionSchemaV100 = lazySchema(() =>
  z.object({
    id: guiHarnessIdSchema,
    label: z.string(),
    enabled: z.boolean().default(true),
    available: z.boolean(),
    error: z.string().nullable(),
    unavailableReason: guiHarnessUnavailableReasonSchema
      .nullable()
      .optional()
      .catch("other"),
    modes: z.array(harnessSurfaceSchema),
    requiresApiKey: z.boolean(),
    supportedPermissionModes: z
      .array(permissionModeSchema)
      .default([...ALL_PERMISSION_MODES]),
    nativeAutoJudge: z.boolean().default(false),
    judgeDefaultModel: z.string().nullable().optional(),
    availabilityPending: z.boolean().catch(false),
    authStatus: PROVIDER_AUTH_STATUS_SCHEMA.optional().catch(undefined),
  }),
);
export type GuiHarnessOptionV100 = z.infer<typeof guiHarnessOptionSchemaV100>;
export const listGuiHarnessesResponseSchemaV100 = lazySchema(() =>
  z.object({
    harnesses: z.array(guiHarnessOptionSchemaV100),
  }),
);
export type ListGuiHarnessesResponseV100 = z.infer<
  typeof listGuiHarnessesResponseSchemaV100
>;

// ── Frozen protocol-v10.1 catalog row + response (pre-`canJudge`) ──
// 10.1 is released, so it stops binding the live row here and 10.2 opens above
// it for `canJudge`. A field-for-field hand copy, as 10.0's is.
//
// Do NOT add fields here; add them to `guiHarnessOptionSchema` above, which
// only 10.2 (the head line) binds.
export const guiHarnessOptionSchemaV101 = lazySchema(() =>
  z.object({
    id: guiHarnessIdSchema,
    label: z.string(),
    enabled: z.boolean().default(true),
    available: z.boolean(),
    error: z.string().nullable(),
    unavailableReason: guiHarnessUnavailableReasonSchema
      .nullable()
      .optional()
      .catch("other"),
    modes: z.array(harnessSurfaceSchema),
    requiresApiKey: z.boolean(),
    supportedPermissionModes: z
      .array(permissionModeSchema)
      .default([...ALL_PERMISSION_MODES]),
    nativeAutoJudge: z.boolean().default(false),
    judgeDefaultModel: z.string().nullable().optional(),
    availabilityPending: z.boolean().catch(false),
    authStatus: PROVIDER_AUTH_STATUS_SCHEMA.optional().catch(undefined),
    sandboxCredentialMode: guiHarnessSandboxCredentialModeSchema
      .nullable()
      .optional()
      .catch(null),
    sandboxCredentialNote: z.string().nullable().optional(),
  }),
);
export type GuiHarnessOptionV101 = z.infer<typeof guiHarnessOptionSchemaV101>;
export const listGuiHarnessesResponseSchemaV101 = lazySchema(() =>
  z.object({
    harnesses: z.array(guiHarnessOptionSchemaV101),
  }),
);
export type ListGuiHarnessesResponseV101 = z.infer<
  typeof listGuiHarnessesResponseSchemaV101
>;

export type ListGuiHarnessesResponse = z.infer<
  typeof listGuiHarnessesResponseSchema
>;

export const listGuiAgentModelsRequestSchema = lazySchema(() =>
  z.object({
    harnessId: guiHarnessIdSchema,
    workingDirectory: z.string().nullable(),
  }),
);
export type ListGuiAgentModelsRequest = z.infer<
  typeof listGuiAgentModelsRequestSchema
>;

/**
 * 1.1 carries the OpenCode line of the chat the picker belongs to, so a chat
 * bound to OpenCode 2 lists OpenCode 2's models. Absent (and every 1.0
 * caller) means "a chat that has no line yet": the host answers with the line
 * that chat's first send would record.
 */
export const listGuiAgentModelsRequestSchemaV11 = lazySchema(() =>
  listGuiAgentModelsRequestSchema.extend({
    opencodeLine: opencodeLineSchema.optional(),
  }),
);

/**
 * 1.2 carries the account whose model list is wanted, as
 * `listGuiAgentCommandsRequestSchemaV11` does for commands: a provider's
 * models and their speed tiers are the account's (Codex advertises a tier
 * per plan), so a picker on a managed profile asks for that profile's list.
 * Absent or `null` (and every 1.1 caller) is the ambient account; absent
 * rather than defaulted so an ambient request's bytes, and the cache slot the
 * client keys on them, are the 1.1 ones.
 */
export const listGuiAgentModelsRequestSchemaV12 = lazySchema(() =>
  listGuiAgentModelsRequestSchemaV11.extend({
    profileId: z.string().nullable().optional(),
  }),
);

export const listGuiAgentModelsResponseSchema = lazySchema(() =>
  z.object({
    harnessId: guiHarnessIdSchema,
    models: z.array(guiAgentModelOptionSchema),
  }),
);
export type ListGuiAgentModelsResponse = z.infer<
  typeof listGuiAgentModelsResponseSchema
>;

/**
 * One provider's models across every account of it on this computer.
 * `refresh` asks the accounts again; without it only an account the computer
 * has no current list for is asked.
 */
export const listProviderModelsRequestSchema = lazySchema(() =>
  z.object({
    harnessId: guiHarnessIdSchema,
    refresh: z.boolean(),
  }),
);
export type ListProviderModelsRequest = z.infer<
  typeof listProviderModelsRequestSchema
>;

/**
 * Answered at once from the lists the computer remembers, never after waiting
 * for a provider. Each model is listed once, in the order routing tries them.
 * `accountsPending` counts the accounts still to be asked, so a caller asks
 * again while it is above zero. `error` is set only when no account has
 * answered yet and none is pending.
 */
export const listProviderModelsResponseSchema = lazySchema(() =>
  z.object({
    harnessId: guiHarnessIdSchema,
    models: z.array(guiAgentModelOptionSchema),
    accountsPending: z.number().int().nonnegative(),
    error: z.string().nullable(),
  }),
);
export type ListProviderModelsResponse = z.infer<
  typeof listProviderModelsResponseSchema
>;

export const listGuiAgentCommandsRequestSchema = lazySchema(() =>
  z.object({
    harnessId: guiHarnessIdSchema,
    workingDirectory: z.string().nullable(),
    workingDirectories: z.array(z.string()).default([]),
  }),
);
export type ListGuiAgentCommandsRequest = z.infer<
  typeof listGuiAgentCommandsRequestSchema
>;

/** 1.1 carries the account whose environment the command catalog describes. */
export const listGuiAgentCommandsRequestSchemaV11 = lazySchema(() =>
  listGuiAgentCommandsRequestSchema.extend({
    profileId: z.string().nullable().default(null),
  }),
);

/**
 * 1.2 carries the chat's OpenCode line, with the meaning (and the absence) of
 * `listGuiAgentModelsRequestSchemaV11`'s.
 */
export const listGuiAgentCommandsRequestSchemaV12 = lazySchema(() =>
  listGuiAgentCommandsRequestSchemaV11.extend({
    opencodeLine: opencodeLineSchema.optional(),
  }),
);

export const listGuiAgentCommandsResponseSchema = lazySchema(() =>
  z.object({
    harnessId: guiHarnessIdSchema,
    commands: z.array(guiAgentCommandOptionSchema),
  }),
);
export type ListGuiAgentCommandsResponse = z.infer<
  typeof listGuiAgentCommandsResponseSchema
>;

/**
 * The chat whose agent's skills are wanted. The host works out an existing
 * chat's bot itself, by the rule its turns use. A chat not started yet has no
 * record there, so it names the bot it will belong to, `null` for none.
 */
export const listAgentSkillsRequestSchema = lazySchema(() =>
  z.object({
    harnessId: guiHarnessIdSchema,
    epicId: z.string().min(1),
    chat: z.discriminatedUnion("kind", [
      z.object({ kind: z.literal("existing"), chatId: z.string().min(1) }),
      z.object({
        kind: z.literal("new"),
        botChatId: z.string().min(1).nullable(),
      }),
    ]),
  }),
);
export type ListAgentSkillsRequest = z.infer<
  typeof listAgentSkillsRequestSchema
>;

/**
 * The skills that agent has beyond those `agent.gui.listCommands` lists for
 * everyone: its task's and its bot's, and any of them that stands over another
 * skill of its name. A row here is used instead of a `listCommands` row of the
 * same name, ignoring case.
 */
export const listAgentSkillsResponseSchema = lazySchema(() =>
  z.object({
    skills: z.array(guiAgentCommandOptionSchema),
  }),
);
export type ListAgentSkillsResponse = z.infer<
  typeof listAgentSkillsResponseSchema
>;

export const getGuiAgentPlanRequestSchema = lazySchema(() =>
  z.object({
    epicId: z.string(),
    chatId: z.string(),
    planId: z.string(),
  }),
);
export type GetGuiAgentPlanRequest = z.infer<
  typeof getGuiAgentPlanRequestSchema
>;

export const getGuiAgentPlanUnavailableReasonSchema = lazySchema(() =>
  z.enum(["blob_missing"]),
);
export type GetGuiAgentPlanUnavailableReason = z.infer<
  typeof getGuiAgentPlanUnavailableReasonSchema
>;

export const getGuiAgentPlanResponseSchema = lazySchema(() =>
  z.object({
    planId: z.string(),
    markdown: z.string(),
    source: planSourceSchema,
    planStatus: planStatusSchema,
    contentHash: z.string().nullable(),
    unavailableReason: getGuiAgentPlanUnavailableReasonSchema.nullable(),
  }),
);
export type GetGuiAgentPlanResponse = z.infer<
  typeof getGuiAgentPlanResponseSchema
>;

export const guiAgentModelUltracodeSchema = lazySchema(() =>
  z.object({ ultracodeOffered: z.boolean().optional() }),
);
export type GuiAgentModelUltracode = z.infer<
  typeof guiAgentModelUltracodeSchema
>;
