import {
  credentialHomeSchema,
  credentialVersionSchema,
  credentialIdentitySchema,
  environmentPresenceCauseSchema,
} from "./provider-credential-home-schemas";
/**
 * Schemas for the `providers.*` host RPC surface. Manages the CLI binary
 * Traycer runs for each provider (Codex / Claude Code / OpenCode).
 *
 * Each provider exposes a set of candidates - the host-bundled binary, the
 * binary auto-discovered on PATH (resolved to its real absolute path), and
 * any custom paths the user added. The user selects one via a radio in
 * Settings → Providers; the selection + custom paths + enabled flag persist
 * per-device (== per-host) in
 * `~/.traycer/host/config/provider-overrides.json`.
 */
import { z } from "zod";
import {
  guiHarnessIdSchema,
  type TuiHarnessId,
} from "@traycer/protocol/host/agent/shared";
import { autoJudgeKindSchema } from "@traycer/protocol/host/auto-mode/contracts";
import { projectOntoFrozenLine } from "./frozen-line-projection";
import {
  providerIdSchema,
  providerIdSchemaV10,
  providerIdSchemaV20,
  type ProviderId,
  type ProviderIdV10,
  type ProviderIdV20,
} from "./provider-ids";
import {
  DEFAULT_PROVIDER_NATIVE_CAPABILITIES,
  DEFAULT_PROVIDER_NATIVE_CAPABILITIES_V70_PREIMAGE,
  modelProviderAuthActionSchema,
  modelProviderAuthCancelContextSchema,
  modelProviderAuthPollContextSchema,
  modelProviderAuthResultSchema,
  modelProvidersListResultSchema,
  modelProvidersListResultSchemaV10,
  nativeAuthActionSchema,
  nativeAuthPollContextSchema,
  nativeAuthResultSchema,
  nativeListQuerySchema,
  nativeListQuerySchemaV1016,
  nativeListResultSchema,
  nativeListResultSchemaV1016,
  nativeListResultSchemaV1022,
  nativeListResultSchemaV1025,
  nativeListResultSchemaBeforeMcpRemedies,
  nativeListResultSchemaV101Preimage,
  nativeListResultSchemaV70Preimage,
  nativeMutationResultSchema,
  nativeMutationResultSchemaV14,
  nativeMutationResultSchemaV15,
  nativeMutationResultSchemaV10Preimage,
  nativeMutationResultSchemaV11Preimage,
  nativeMutationSchema,
  nativeMutationSchemaV12,
  nativeMutationSchemaV15,
  nativeMutationSchemaV10Preimage,
  providerNativeAccountSelectorSchema,
  providerNativeCapabilitiesSchema,
  providerNativeCapabilitiesSchemaBeforeOpenChatPlugins,
  providerNativeCapabilitiesSchemaBeforeMcpRemedies,
  providerNativeCapabilitiesSchemaV70,
  providerNativeCapabilitiesSchemaV70Preimage,
  providerSkillRemovalIdSchema,
  type ModelProviderAuthAction,
  type ModelProviderAuthCancelContext,
  type ModelProviderAuthPollContext,
  type ModelProviderAuthResult,
  type ModelProvidersListResult,
  type NativeAuthAction,
  type NativeAuthPollContext,
  type NativeAuthResult,
  type NativeListQuery,
  type NativeListResult,
  type NativeMutation,
  type NativeMutationResult,
  type ProviderNativeCapabilities,
  type ProviderNativeCapabilitiesBeforeOpenChatPlugins,
  type ProviderNativeCapabilitiesV70Preimage,
} from "./provider-native-schemas";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";
import { opencodeLineSchema } from "@traycer/protocol/common/opencode-line";
import { releasedExecutableWriteGrantSchema } from "@traycer/protocol/host/released-executable-write-grant";

export {
  providerIdSchema,
  providerIdSchemaV10,
  providerIdSchemaV20,
  type ProviderId,
  type ProviderIdV10,
  type ProviderIdV20,
};

/**
 * Frozen provider id set as shipped in protocol v3.0 (with Amp, before Devin/Pi).
 * Add ids to the live `providerIdSchema` and filter them out of v3.0
 * `providers.list` via the downgrade bridges.
 */
export const providerIdSchemaV30 = lazySchema(() =>
  z.enum([
    "claude-code",
    "codex",
    "opencode",
    "cursor",
    "traycer",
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
export type ProviderIdV30 = z.infer<typeof providerIdSchemaV30>;

/**
 * Frozen provider id set as shipped in protocol v4.0 (with Devin/Pi, before
 * Hermes/omp). Keep new ids in the live `providerIdSchema` and filter them
 * out of v4.0 `providers.list` via the downgrade bridges.
 */
export const providerIdSchemaV40 = lazySchema(() =>
  z.enum([
    "claude-code",
    "codex",
    "opencode",
    "cursor",
    "traycer",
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
export type ProviderIdV40 = z.infer<typeof providerIdSchemaV40>;

/**
 * Frozen provider id set as shipped in protocol v5.0 (with Hermes, before omp).
 *
 * This line IS released - `cli-v1.1.8` (tagged 2026-07-25) shipped v5.0, so a
 * client in the field strict-decodes exactly these ids and would reject `omp`
 * on the full-catalog `providers.list` broadcast. omp opened v6.0 instead.
 */
export const providerIdSchemaV50 = lazySchema(() =>
  z.enum([
    "claude-code",
    "codex",
    "opencode",
    "cursor",
    "traycer",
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
export type ProviderIdV50 = z.infer<typeof providerIdSchemaV50>;

/**
 * Frozen provider id set as shipped in protocol v6.0 (v5.0 plus omp).
 *
 * Released clients strictly decode these ids. Add providers on a new major.
 */
export const providerIdSchemaV60 = lazySchema(() =>
  z.enum([
    "claude-code",
    "codex",
    "opencode",
    "cursor",
    "traycer",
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
export type ProviderIdV60 = z.infer<typeof providerIdSchemaV60>;

/**
 * Frozen provider id set as shipped in protocol v7.0 (v6.0 plus huggingface).
 */
export const providerIdSchemaV70 = lazySchema(() =>
  z.enum([
    "claude-code",
    "codex",
    "opencode",
    "cursor",
    "traycer",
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
export type ProviderIdV70 = z.infer<typeof providerIdSchemaV70>;

/**
 * Frozen provider id set as `cli-v1.3.0` / `host-v1.3.0` shipped v8.0 - i.e.
 * everything before Antigravity.
 *
 * Extend the live `providerIdSchema` and drop newer ids on downgrade to v8.
 */
export const providerIdSchemaV80 = lazySchema(() =>
  z.enum([
    "claude-code",
    "codex",
    "opencode",
    "cursor",
    "traycer",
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
export type ProviderIdV80 = z.infer<typeof providerIdSchemaV80>;

/**
 * The id set `providers.list@9.0` and `@9.1` actually shipped: v8.0's twenty
 * plus Antigravity.
 *
 * Keep this enum independent of `providerIdSchema` so adding a harness
 * cannot widen either released line.
 */
export const providerIdSchemaV91 = lazySchema(() =>
  z.enum([
    "claude-code",
    "codex",
    "opencode",
    "cursor",
    "traycer",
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
export type ProviderIdV91 = z.infer<typeof providerIdSchemaV91>;

/** Human-readable provider names, shared by the host and the GUI. */
export const PROVIDER_DISPLAY_NAMES: Record<ProviderId, string> = {
  "claude-code": "Claude Code",
  codex: "Codex",
  opencode: "OpenCode",
  cursor: "Cursor",
  traycer: "Traycer",
  grok: "Grok",
  qwen: "Qwen Code",
  kiro: "Kiro",
  droid: "Droid",
  kimi: "Kimi",
  copilot: "Copilot",
  kilocode: "Kilo Code",
  openrouter: "OpenRouter",
  amp: "Amp",
  devin: "Devin",
  pi: "Pi",
  hermes: "Hermes Agent",
  omp: "Oh My Pi",
  huggingface: "Hugging Face",
  reasonix: "Reasonix",
  antigravity: "Antigravity",
  commandcode: "Command Code",
};

/**
 * Canonical TUI-harness-id → provider-overrides-id map. The harness layer uses
 * `claude`; the provider-CLI config (Settings, `provider-overrides.json`) uses
 * `claude-code`. Single source of truth shared by the host's
 * `harnessIdToProviderId` and the GUI launch picker's args pre-fill, so the
 * two can't drift.
 */
export const TUI_HARNESS_ID_TO_PROVIDER_ID: Record<TuiHarnessId, ProviderId> = {
  claude: "claude-code",
  codex: "codex",
  opencode: "opencode",
  cursor: "cursor",
};

/**
 * `line` on the bundled arm names which Managed row the user picked, and only
 * OpenCode offers more than one. Absent means "Managed, Traycer's default":
 * that is every selection stored before the line existed, and every pick from
 * a client that shows a single Managed row. It is an optional KEY rather than
 * a second `bundled` arm, so a released host's within-major re-parse strips it
 * instead of refusing the request. First published by
 * `providers.setSelection@2.2` and `providers.list@10.6`; every released line
 * binds {@link providerSelectionSchemaV10} instead.
 */
export const providerSelectionSchema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    z.object({
      kind: z.literal("bundled"),
      line: opencodeLineSchema.optional(),
    }),
    z.object({ kind: z.literal("path") }),
    z.object({ kind: z.literal("custom"), path: z.string() }),
  ]),
);
export type ProviderSelection = z.infer<typeof providerSelectionSchema>;

/**
 * The selection every released line shipped, before the bundled arm carried
 * `line`. A hand copy rather than an `.omit()` of the live arm, so the next
 * key added there cannot reach a frozen line. Its arms are plain objects, so a
 * reparse through it strips `line`.
 */
export const providerSelectionSchemaV10 = lazySchema(() =>
  z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("bundled") }),
    z.object({ kind: z.literal("path") }),
    z.object({ kind: z.literal("custom"), path: z.string() }),
  ]),
);

export const providerCliCandidateSchema = lazySchema(() =>
  z.object({
    kind: z.enum(["bundled", "path", "custom"]),
    // bundled: resolved bundled path or "" when not installed.
    // path/custom: absolute path to the binary.
    path: z.string(),
    version: z.string().nullable(),
    available: z.boolean(),
    // True while the version is still being probed in the background; the
    // client re-fetches until it flips false.
    versionPending: z.boolean(),
  }),
);
export type ProviderCliCandidate = z.infer<typeof providerCliCandidateSchema>;

/**
 * Why an `error` arm's install is stuck, as a closed vocabulary the renderer
 * can write copy against. Derived host-side from the typed verification code
 * (never sniffed from a message), so UI copy and the internal classification
 * cannot drift: `disk-full` is the ENOSPC/EDQUOT class, `verification` is a
 * `definitively-invalid` verdict, `network` is a registry/transport failure,
 * and `unknown` is the honest catch-all for a failure the host could not
 * classify any further.
 *
 * A stalled sibling download lease (`live-owner-stalled`) is retryable
 * with a real `retryAtMs`. Judge stalls by lack of progress, since a large
 * pack can take arbitrarily long. This says nothing about the network.
 *
 * These three reasons carry `retryAtMs: null` and must hide the retry button:
 *
 * - `unrepairable`: a digest-verified artifact is defective, e.g. invalid
 *   pack.json or incomplete manifest coverage. A repeat download would
 *   fail identically. The host refuses installs of that version.
 * - `trust-unavailable`: registry trust could not be established, e.g.
 *   because keyring verification failed. Unlike a host without managed
 *   packs or trust roots by design (null state), this is an outage.
 *   `ensurePack` checks trust before refusing. Restarting retries the
 *   check. Reconnecting alone does not trigger it.
 * - `local-storage-mismatch`: two independently fetched copies passed size
 *   and signed digest checks for the same digest but read back differently
 *   from local storage. Stop automatic refetch to avoid endless downloads.
 *   Investigate this device's storage before blaming the published artifact.
 */
export const providerManagedInstallErrorReasonSchema = lazySchema(() =>
  z.enum([
    "disk-full",
    "network",
    "verification",
    "unknown",
    "unrepairable",
    "live-owner-stalled",
    "trust-unavailable",
    "local-storage-mismatch",
  ]),
);
export type ProviderManagedInstallErrorReason = z.infer<
  typeof providerManagedInstallErrorReasonSchema
>;

/**
 * Install lifecycle of a provider's managed (registry-backed) binary pack.
 * `absent` - never downloaded, or GC'd; `downloading` - fetch in progress,
 * `percent` a best-effort progress estimate; `installed` - present and
 * spawnable; `error` - the install failed and is not being retried until
 * `retryAtMs`. Carried at the provider level (there is exactly one managed
 * candidate per provider) rather than nested on `providerCliCandidateSchema`,
 * which is shared byte-for-byte with the frozen v1.0/v2.0/v3.0 wire shapes -
 * nesting it there would leak a new key into already-released responses (the
 * providers.list #258 class). `null` (see `managedInstallState` below) means
 * the host predates the provider pack registry, or - during the staged
 * bundled -> managed rollout - this provider hasn't been cut over yet; the
 * renderer falls back to today's `available`-flag rendering on the bundled
 * candidate in both cases, never inferring one lifecycle from the other.
 *
 * `downloading.percent` is NULLABLE, and that is a real state rather than
 * defensive typing: when a *live sibling host* sharing the same pack store
 * owns the download (per-cell lease, N13), this host can see that a transfer
 * is in progress but has no access to the owner's in-memory byte counter.
 * Reporting `absent` there would be a lie - the pack is being fetched - so the
 * observer reports `downloading` with no percent and the renderer shows an
 * indeterminate indicator. Every percent consumer must handle null.
 *
 * Downgrades to v6 and earlier strip this field. Decoders without the
 * error arm can catch it as null and fall back to `available`, losing the
 * failure message. Add new arms on a new major.
 */
export const providerManagedInstallStateSchema = lazySchema(() =>
  z.discriminatedUnion("status", [
    // No managed copy means no version. For install targets consult
    // `managedVersions.available` and its recommended/current flags.
    z.object({ status: z.literal("absent") }),
    z.object({
      status: z.literal("downloading"),
      // Show indeterminate progress for a sibling's unknown percent.
      // A stalled sibling instead reports the `live-owner-stalled` error.
      percent: z.number().min(0).max(100).nullable(),
      // Ships with v7.0; the v7->v6 bridge strips it. Nullable because a host
      // can be waiting behind a sibling's lease before it has resolved which
      // version that sibling is fetching.
      // Optional for older host literals. Treat omission like null (unknown),
      // which also catches malformed values.
      version: z.string().nullable().catch(null).optional(),
    }),
    z.object({
      status: z.literal("installed"),
      // Ships with v7.0; the v7->v6 bridge strips it. Nullable so a host that
      // can see a usable managed copy but cannot cheaply name its version
      // (the poll lane runs no per-dir verification) reports the truth rather
      // than guessing. Optional for the reason given on the arm above.
      version: z.string().nullable().catch(null).optional(),
    }),
    z.object({
      status: z.literal("error"),
      reason: providerManagedInstallErrorReasonSchema,
      // The version the failed attempt was for. Ships with v7.0; the v7->v6
      // bridge strips it. Nullable: a failure early enough to precede target
      // resolution (a keyring that would not verify - `trust-unavailable`) has
      // no version to name, and inventing one would misattribute a host-wide
      // outage to a specific build. Optional for the reason given on the
      // `downloading` arm.
      version: z.string().nullable().catch(null).optional(),
      // Operator-facing detail behind the reason (the underlying error text).
      // Never the primary copy - the renderer writes its own from `reason`.
      message: z.string(),
      // Earliest automatic retry in epoch ms. Negative or fractional values
      // are producer errors. Null means none scheduled. Check `reason` before
      // offering manual retry.
      retryAtMs: z.number().int().nonnegative().nullable(),
    }),
  ]),
);
export type ProviderManagedInstallState = z.infer<
  typeof providerManagedInstallStateSchema
>;

/**
 * Frozen `providers.list@7.0` snapshot of
 * `providerManagedInstallErrorReasonSchema` - a hand-copy, NOT derived from the
 * live enum via `.extract()`/`.exclude()`, exactly like the frozen provider id
 * enums above. See the live enum's doc block for what each member means; this
 * copy exists to pin the MEMBER SET, not to restate the semantics.
 *
 * A reason added to the live enum must not appear here. It would reach a v7.0
 * peer whose released client has no copy for it, and because the field carries
 * `.catch(null)` that client normalizes the whole `managedInstallState` to
 * `null` - a stuck install renders as a silently-unavailable row with no
 * message, which is worse than the generic copy it would have shown for a
 * reason it did know.
 */
export const providerManagedInstallErrorReasonSchemaV70 = lazySchema(() =>
  z.enum([
    "disk-full",
    "network",
    "verification",
    "unknown",
    "unrepairable",
    "live-owner-stalled",
    "trust-unavailable",
    "local-storage-mismatch",
  ]),
);
export type ProviderManagedInstallErrorReasonV70 = z.infer<
  typeof providerManagedInstallErrorReasonSchemaV70
>;

/**
 * Freeze the four arms and nested reason enum independently of the live
 * schema. Non-strict objects strip newer keys such as `version` on decode.
 * Add fields and arms to the live schema for a new `providers.list` major.
 */
export const providerManagedInstallStateSchemaV70Preimage = lazySchema(() =>
  z.discriminatedUnion("status", [
    z.object({ status: z.literal("absent") }),
    z.object({
      status: z.literal("downloading"),
      percent: z.number().min(0).max(100).nullable(),
    }),
    z.object({ status: z.literal("installed") }),
    z.object({
      status: z.literal("error"),
      reason: providerManagedInstallErrorReasonSchemaV70,
      message: z.string(),
      retryAtMs: z.number().int().nonnegative().nullable(),
    }),
  ]),
);
export type ProviderManagedInstallStateV70Preimage = z.infer<
  typeof providerManagedInstallStateSchemaV70Preimage
>;

// ── v7.0: per-pack managed version manager ─────────────────────────────────
//
// The single-slot `managedInstallState` above answers "what is the managed
// copy doing"; everything below answers "which managed versions exist on this
// machine, and what may the user do with them". Both ride v7.0 together; the
// v7->v6 bridge strips the whole group.
//
// Keyed by PACK, not by provider: one pack serves several providers (the
// opencode pack backs opencode/traycer/openrouter/huggingface), so every
// provider row on that pack carries the same `packId` and the same
// `managedVersions`, and clients render one shared panel from whichever row
// they have. Per-provider policy on a machine-shared cell would be
// self-contradictory - see the design's D5.

/**
 * Whether the registry channel still vouches for a version, and how.
 *
 * Four of the five are channel-head facts; `uncertified` is the odd one and
 * the easiest to erase, so it is spelled out here. It means the version is
 * INSTALLED ON DISK but the head no longer carries it - a build the user
 * already runs that has simply aged out of publication. It stays usable and
 * deletable and is NOT re-downloadable, which is exactly why it cannot be
 * folded into either neighbour: calling it `eligible` promises a fresh copy
 * the registry can no longer serve, and calling it `yanked` accuses the
 * publisher of a withdrawal that never happened (a yank is typically a
 * security pull and the UI says so). "No longer published" is a third thing.
 *
 * `yanked` rows can legitimately arrive with `sizeBytes: null` - a yank
 * tombstone outlives the assets it describes, so the head knows the version
 * was withdrawn without knowing how big it was.
 *
 * `below-security-floor` and `host-ineligible` are both hard blocks rather
 * than advice: the execute-time gate positively refuses those versions, so
 * offering a download would be offered-then-failed by construction (D2).
 */
export const providerPackVersionCertificationSchema = lazySchema(() =>
  z.enum([
    "eligible",
    "yanked",
    "below-security-floor",
    "host-ineligible",
    "uncertified",
  ]),
);
export type ProviderPackVersionCertification = z.infer<
  typeof providerPackVersionCertificationSchema
>;

/**
 * Why an on-disk version dir cannot be served, derived from the host's
 * verification verdict layer (N5).
 *
 * `corrupt` and `unverified` are NOT synonyms and must not be merged. `corrupt`
 * is a DEFINITIVE verdict - the bytes were read and are known bad. `unverified`
 * is an INDETERMINATE one - the host could not reach a verdict at all (a
 * keyring blip, an `EACCES` on the dir), so the copy may be perfectly fine.
 * The host keeps the four-way verdict split deliberately; collapsing the
 * indeterminate case into the known-bad one tells a user their download is
 * damaged when the real fault is a transient permission or trust problem, and
 * points them at re-downloading 40 MB instead of at the actual cause.
 *
 * `condemned` is the terminal one: a persisted verdict that this build is
 * defective on this machine for good. It renders as a permanent failure row
 * with NO retry affordance - `providers.installPackVersion` refuses it.
 */
export const providerPackVersionUnusableReasonSchema = lazySchema(() =>
  z.enum(["condemned", "quarantined", "corrupt", "unverified"]),
);
export type ProviderPackVersionUnusableReason = z.infer<
  typeof providerPackVersionUnusableReasonSchema
>;

/**
 * Per-version install state inside the version manager. Distinct from the
 * single-slot `providerManagedInstallStateSchema`: this one adds the
 * `unusable` arm, because a version dir can be present-but-unservable, which
 * the single slot has no way to say (it reports the CURRENT target, and a
 * target that cannot be served is simply not current).
 *
 * The `downloading` arm's nullable `percent` carries the same meaning as it
 * does on the single slot, and the same warning applies: a sibling host owning
 * the transfer reports `downloading` with `percent: null`, which is a
 * transient, self-resolving state and NOT a failure.
 */
export const providerPackVersionInstallStateSchema = lazySchema(() =>
  z.discriminatedUnion("status", [
    z.object({ status: z.literal("absent") }),
    z.object({
      status: z.literal("downloading"),
      percent: z.number().min(0).max(100).nullable(),
    }),
    z.object({ status: z.literal("installed") }),
    z.object({
      status: z.literal("unusable"),
      reason: providerPackVersionUnusableReasonSchema,
    }),
    z.object({
      status: z.literal("error"),
      reason: providerManagedInstallErrorReasonSchema,
      message: z.string(),
      retryAtMs: z.number().int().nonnegative().nullable(),
    }),
  ]),
);
export type ProviderPackVersionInstallState = z.infer<
  typeof providerPackVersionInstallStateSchema
>;

/** One row in the version manager: a version the user can act on. */
export const providerPackVersionSchema = lazySchema(() =>
  z.object({
    version: z.string(),
    // Null for a yank tombstone whose assets the registry has already pruned -
    // the head remembers the withdrawal, not the size. Renderers must not print
    // "0 MB" for it.
    sizeBytes: z.number().int().nonnegative().nullable(),
    certification: providerPackVersionCertificationSchema,
    // True for the baked pin - the build this Traycer release is paired with.
    // Rendered "Recommended".
    recommended: z.boolean(),
    current: z.boolean(),
    installState: providerPackVersionInstallStateSchema,
  }),
);
export type ProviderPackVersion = z.infer<typeof providerPackVersionSchema>;

/**
 * The per-pack version manager's state. Null on a provider with no managed
 * pack (see `packId`).
 */
export const providerManagedVersionsSchema = lazySchema(() =>
  z.object({
    autoDownload: z.boolean(),
    // Null = auto (follow the newest eligible). A pin may sit below the baked
    // pin (D1 as revised 2026-08-12): the RPC refuses only versions the signed
    // head positively rules out (`below-security-floor` / `host-ineligible`).
    // No ping-pong follows - target derivation consults the user pin before the
    // baked pin, and the forward-only current-walk governs only unpinned cells.
    pinnedVersion: z.string().nullable(),
    // Only ever non-null while auto-download is paused or a pin is set: with
    // auto-download on there is nothing to announce, since a newer eligible
    // version installs itself. Computed from the LAST DURABLY-SEEN channel head
    // rather than live knowledge, so it does not flap when head knowledge
    // expires or the host boots offline (D7).
    updateAvailable: z.object({ version: z.string() }).nullable(),
    // Other provider ids served by this same pack, so the panel can name the
    // sharing ("Shared by OpenCode, Traycer, OpenRouter, Hugging Face"). Excludes
    // the provider whose row carries it.
    //
    // `.catch([])` is load-bearing, not decoration: without it a single id this
    // client's enum does not know (a newer host, mid-rollout) throws, and because
    // the throw happens inside `managedVersions` the FIELD-level `.catch(null)`
    // swallows the entire version manager - panel gone, not one label missing.
    // Degrading to "shared with nobody" costs a sentence of copy instead.
    sharedWithProviders: z.array(providerIdSchema).catch([]),
    // Total on-disk footprint of this pack across every retained version. Packs
    // run 100-500 MB, and a panel that invites the user to keep versions without
    // showing the cost invites disk surprises. Null when the host cannot cheaply
    // size the cell.
    totalSizeBytes: z.number().int().nonnegative().nullable(),
    // Union of channel-head versions (>= the baked pin) and versions installed
    // on disk - see `certification` for how the two sources are distinguished.
    available: z.array(providerPackVersionSchema),
  }),
);
export type ProviderManagedVersions = z.infer<
  typeof providerManagedVersionsSchema
>;

/**
 * Frozen `providers.list@7.x` version-manager state: identical to the live
 * schema except `sharedWithProviders` is pinned to `providerIdSchemaV70`.
 *
 * Freezing the row keys alone leaves this nested enum open. A new id
 * would make `.catch([])` discard all sharing labels on a v7 client.
 * Keep the `frozen-catalog-lines` fixture and widen only on a new major.
 */
export const providerManagedVersionsSchemaV70 = lazySchema(() =>
  z.object({
    autoDownload: z.boolean(),
    pinnedVersion: z.string().nullable(),
    updateAvailable: z.object({ version: z.string() }).nullable(),
    sharedWithProviders: z.array(providerIdSchemaV70).catch([]),
    totalSizeBytes: z.number().int().nonnegative().nullable(),
    available: z.array(providerPackVersionSchema),
  }),
);
export type ProviderManagedVersionsV70 = z.infer<
  typeof providerManagedVersionsSchemaV70
>;

/**
 * Why the version manager cannot be offered for a pack that HAS one.
 *
 * Surface the registry keyring state or missing install manager so a
 * failure is distinguishable from a build without version management.
 *
 * `packId === null` is deliberately NOT a member: a provider with no baked pin
 * has no managed pack at all, so there is nothing to explain and both this and
 * `managedVersions` stay null.
 */
export const providerManagedVersionsUnavailableSchema = lazySchema(() =>
  z.object({
    reason: z.enum([
      // Trust roots are not configured in this build, so no managed registry is
      // reachable by design. Terminal for this install - not a retry.
      "registry-unconfigured",
      // Trust roots exist and a load was attempted and failed (offline,
      // unreachable registry, verification failure). Retried with backoff.
      "registry-unreachable",
      // No load attempted yet this process. Transient by construction: the
      // keyring loader retries, and a later poll answers differently.
      "registry-not-yet-checked",
      // The keyring verified but no install manager is attached, so nothing can
      // enumerate or fetch versions. The wedge-recovery seam.
      "install-manager-unavailable",
    ]),
  }),
);
export type ProviderManagedVersionsUnavailable = z.infer<
  typeof providerManagedVersionsUnavailableSchema
>;

/**
 * What the NEXT execute for this provider would resolve to - not what is
 * "currently running", which the host cannot truthfully report for a provider
 * at all: live sessions pin their binary for life, so several different
 * binaries are legitimately in use at once (`versionVisibility` carries that
 * divergence separately).
 *
 * Computed host-side as a side-effect-free simulation of the execute chain
 * under observe-intent guarantees - no install kick, no holder-pin acquire, no
 * blocking version probes. Clients cannot infer the choice from PATH:
 * managed and bundled builds outrank an auto-detected PATH copy.
 *
 * `path`/`version` are nullable because the resolved candidate may have
 * neither a stable path (the bundled inline build) nor a cheaply-known version
 * - the simulation is explicitly forbidden from probing to find out.
 */
export const providerNextRunBinarySchema = lazySchema(() =>
  z.object({
    kind: z.enum(["managed", "bundled", "path", "custom"]),
    path: z.string().nullable(),
    version: z.string().nullable(),
  }),
);
export type ProviderNextRunBinary = z.infer<typeof providerNextRunBinarySchema>;

/**
 * Host-aggregated, direction-free signal that other active sessions for this
 * provider are bound to a binary other than the one `nextRunBinary` names.
 *
 * Measured against `nextRunBinary`, NOT against `current`: the two coincide
 * whenever the managed copy is what the next run would use, and they diverge
 * exactly when it is not - an explicit PATH selection, or the bundled build
 * serving behind a refused closure-coupled PATH copy. In those cases `current`
 * is not what a new session will get, so counting against it would report
 * divergence from a binary nothing is about to run.
 *
 * Deliberately NOT a bare `pin !== current` boolean: holders legitimately
 * differ (each pins its candidate for its whole life), and a version rollback
 * can make `current` OLDER than a surviving pin - there is no "ahead/behind"
 * to report, only a count. Rollback-specific messaging belongs solely to the
 * `advisory` field below. `differingSessionCount: 0` and `null` both mean
 * "nothing to show" - the renderer never shows a toast for this, only a
 * quiet, self-correcting row indicator.
 *
 * The count is a FLOOR, not a census: the host's holder registry is
 * per-process while the pack store is shared by every host process on the
 * machine, so sessions on a sibling host are not counted. Nothing may decide a
 * destructive action from it.
 */
export const providerVersionVisibilitySchema = lazySchema(() =>
  z.object({
    differingSessionCount: z.number().int().nonnegative(),
  }),
);
export type ProviderVersionVisibility = z.infer<
  typeof providerVersionVisibilitySchema
>;

/**
 * Reserve the nullable advisory for live updates without a protocol bump.
 * `stale-channel` /
 * `cannot-confirm-eligibility` describe a live-channel read that couldn't be
 * trusted; `yank-keep-running` / `yank-rollback` distinguish an informational
 * "still fine" notice from an actionable "session may need reset" one;
 * `row-incompatibility` covers an explicitly selected PATH/custom candidate
 * that fails the closure-coupled version gate.
 */
export const providerAdvisoryKindSchema = lazySchema(() =>
  z.enum([
    "stale-channel",
    "cannot-confirm-eligibility",
    "yank-keep-running",
    "yank-rollback",
    "row-incompatibility",
  ]),
);
export type ProviderAdvisoryKind = z.infer<typeof providerAdvisoryKindSchema>;

export const providerAdvisorySchema = lazySchema(() =>
  z.object({
    kind: providerAdvisoryKindSchema,
    detail: z.string().nullable(),
  }),
);
export type ProviderAdvisory = z.infer<typeof providerAdvisorySchema>;

export const PROVIDER_AUTH_STATUS_SCHEMA_V10 = lazySchema(() =>
  z.enum(["authenticated", "unauthenticated", "unknown"]),
);
export type ProviderAuthStatusV10 = z.infer<
  typeof PROVIDER_AUTH_STATUS_SCHEMA_V10
>;

export const PROVIDER_AUTH_SCHEMA_V10 = lazySchema(() =>
  z.object({
    status: PROVIDER_AUTH_STATUS_SCHEMA_V10,
    badgeText: z.string().nullable(),
    label: z.string().nullable(),
    detail: z.string().nullable(),
  }),
);
export type ProviderAuthV10 = z.infer<typeof PROVIDER_AUTH_SCHEMA_V10>;

export const PROVIDER_AUTH_STATUS_SCHEMA_V20 = lazySchema(() =>
  z.enum([
    "authenticated",
    "unauthenticated",
    "configured",
    "unavailable",
    "unknown",
  ]),
);
export const PROVIDER_AUTH_STATUS_SCHEMA = PROVIDER_AUTH_STATUS_SCHEMA_V20;
export type ProviderAuthStatusV20 = z.infer<
  typeof PROVIDER_AUTH_STATUS_SCHEMA_V20
>;
export type ProviderAuthStatus = ProviderAuthStatusV20;

export const PROVIDER_AUTH_SCHEMA_V20 = lazySchema(() =>
  z.object({
    status: PROVIDER_AUTH_STATUS_SCHEMA_V20,
    badgeText: z.string().nullable(),
    label: z.string().nullable(),
    detail: z.string().nullable(),
  }),
);
export const PROVIDER_AUTH_SCHEMA = PROVIDER_AUTH_SCHEMA_V20;
export type ProviderAuthV20 = z.infer<typeof PROVIDER_AUTH_SCHEMA_V20>;
export type ProviderAuth = ProviderAuthV20;

export const UNKNOWN_PROVIDER_AUTH: ProviderAuth = {
  status: "unknown",
  badgeText: null,
  label: null,
  detail: null,
};

/**
 * Definitive signed-out verdict. Written by the host's auth poison and the
 * probe-less `providers.list` path the instant a credential failure is detected,
 * so the re-auth gate flips without waiting out the cache TTL.
 */
export const UNAUTHENTICATED_PROVIDER_AUTH: ProviderAuth = {
  status: "unauthenticated",
  badgeText: null,
  label: null,
  detail: null,
};

/**
 * Who turned a provider off, and when. Recorded on disable, cleared (null) on
 * enable. The host is single-user today, so this is currently always the
 * local user - captured now for the future cross-user host.
 */
export const providerDisabledBySchema = lazySchema(() =>
  z.object({
    userId: z.string(),
    handle: z.string().nullable(),
    at: z.number(),
  }),
);
export type ProviderDisabledBy = z.infer<typeof providerDisabledBySchema>;

/**
 * Local API-key availability and source. The raw key is never returned over
 * RPC: `stored` is the saved slot and `env` is the computer's shell.
 */
export const providerApiKeyStateSchema = lazySchema(() =>
  z.object({
    supported: z.boolean(),
    configured: z.boolean(),
    source: z.enum(["stored", "env"]).nullable(),
  }),
);
export type ProviderApiKeyState = z.infer<typeof providerApiKeyStateSchema>;

/**
 * A single environment-variable override applied when the host spawns this
 * provider's harness. `value: null` is an explicit *unset* (drop a variable the
 * spawned process would otherwise inherit from the user's shell); a string sets
 * it. Persisted per-provider (== per-host) in `provider-overrides.json`.
 */
export const providerEnvOverrideSchema = lazySchema(() =>
  z.object({
    key: z.string(),
    value: z.string().nullable(),
  }),
);
export type ProviderEnvOverride = z.infer<typeof providerEnvOverrideSchema>;

/**
 * Describes how a user can re-authenticate a provider CLI from the in-chat
 * re-auth banner. The banner only appears for providers that have a web login
 * (so a sign-out is genuinely recoverable in-app); for those it offers a
 * browser-OAuth login (`oauthArgs`) AND/OR pasting a fresh credential into one
 * of `token.vars` (an API key / OAuth token, written as a per-provider env
 * override). API-key-only providers with no web login (Cursor) have no banner at
 * all - their capability is null and a bad key surfaces as a generic error row.
 *
 * Note this is distinct from how a *rejected* credential surfaces: a key/token
 * the host can't verify renders a generic error row (see the harness
 * adapters), not this reconnect affordance.
 */
export const providerLoginCapabilitySchema = lazySchema(() =>
  z.object({
    /** Args to pass to the provider binary for browser-OAuth login, or null if unsupported. */
    oauthArgs: z.array(z.string()).nullable(),
    /**
     * Credential env vars the user can paste a key/token into (e.g.
     * `ANTHROPIC_API_KEY`, `CLAUDE_CODE_OAUTH_TOKEN`), written via
     * `providers.setEnvOverride`. Null when paste-to-reconnect is unsupported.
     */
    token: z.object({ vars: z.array(z.string()) }).nullable(),
    /**
     * Non-null when the provider's `providers.startLogin` child accepts a
     * pasted authorization code on stdin (e.g. Claude's manual-code redirect
     * page - see the code-paste decision log). The GUI shows the paste-code
     * waiting step only for providers with this slot set; the code itself
     * goes over `providers.submitLoginCode`, kept alive via
     * `providers.touchLogin`. Shape carries no fields today - existence alone
     * is the capability signal - but stays an object rather than a boolean so
     * a future paste-flow variant can grow it without a shape change.
     * `.catch(null)` tolerates old host builds that predate this field; old
     * peers degrade to no paste UI.
     */
    codePaste: z.object({}).nullable().catch(null),
    /**
     * Non-null when this provider must be signed in from a real terminal rather
     * than the headless `providers.startLogin` child - the host opens a
     * host-owned PTY over `providers.startTerminalLogin` and delivers the
     * provider's login command into it, and the user reads the device code and
     * URL the CLI prints. Copilot is the case: its `copilot login` prints a
     * device code that a headless child discards while the browser opens the
     * bare `github.com/login/device` page, dead-ending the sign-in. No CLI or
     * SDK exposes that code natively, so Traycer never parses it out - the user
     * reads it from the terminal Traycer opened.
     *
     * Set here, the GUI must NOT offer headless browser OAuth, whatever
     * `oauthArgs` says; the host refuses `providers.startLogin` for the same
     * reason, so a released client that predates this field cannot start a
     * concurrent broken flow. The command the terminal runs is host-owned and is
     * NOT `oauthArgs` - that is the headless command. A provider with no
     * headless command at all (Qwen, Droid, OMP, OpenCode: the sign-in lives
     * inside their own TUI, so the host launches the CLI itself) declares this
     * with `oauthArgs: null`, which is exactly what keeps the headless button
     * hidden on older clients - so a GUI gate reads this field alone and never
     * requires `oauthArgs` beside it. Shape carries no fields today - existence
     * alone is the signal - but stays an object for the same reason `codePaste`
     * does.
     *
     * `.catch(null)` hardens a present-but-unrecognized value. A genuinely
     * ABSENT key (an old host that predates the field, decoded through the
     * client's negotiated frozen schema) reads `undefined`, not `null` - the
     * v6->v7 upgrade bridge fills it, and GUI gates must test
     * `!== null && !== undefined`.
     */
    terminalLogin: z.object({}).nullable().catch(null),
    /**
     * Non-null when the headless `providers.startLogin` flow completes WITHOUT a
     * loopback callback on the host - a device-code flow the user finishes in
     * their own browser, or a paste-code page. That is what makes the sign-in
     * drivable from a REMOTE host, where nothing on the user's machine can answer
     * a `http://localhost:<port>` redirect the host opened.
     *
     * The host must tell the client. Kimi supports device login without
     * Codex's `--device-auth` flag. `codePaste` also permits remote login but
     * would wrongly enable piped stdin, a rolling deadline and a paste form
     * for polling flows. An empty object is enough to signal remote safety.
     *
     * The 9.1 → 9.2 bridge fills the marker for older peers. Parsing catches
     * malformed values as null, but same-version transport casts without
     * parsing. Fail closed on omission with `Boolean(...)` in
     * `providerLoginIsRemoteSafe`. An absent key passes `!== null`.
     */
    remoteSafe: z.object({}).nullable().catch(null),
    /**
     * Non-null when the provider's OWN headless login child opens a browser on
     * the machine it runs on. A fact about the PROVIDER's flow - not about the
     * host, and not about the caller.
     *
     * The GUI reads it to decide whether to open `startLogin`'s URL itself
     * (`shouldAutoOpenLoginUrl`). Opening a URL a child already opened
     * double-opens a consent page on one `state`, which is a visible bug; not
     * opening one nothing opened leaves the user staring at a waiting step.
     *
     * Browser launch is independent of both `remoteSafe` and `userCode`.
     * Kimi opens its own browser during device login. Codex and Grok print
     * a URL for the GUI to open.
     *
     * Null makes no claim. Risk a second tab over leaving the user with none.
     * It also covers terminal login and null `oauthArgs`, where no headless
     * waiting step can observe the marker (even if Amp opens a browser).
     *
     * Like `remoteSafe`, this marker uses object presence, catches malformed
     * values as null and is filled for older peers on the 9.1 → 9.2 hop.
     */
    selfOpensBrowser: z.object({}).nullable().catch(null),
  }),
);
export type ProviderLoginCapability = z.infer<
  typeof providerLoginCapabilitySchema
>;

/**
 * Freeze v1–v3 login capabilities by hand. An `.omit()` on the live
 * schema would still inherit future fields beyond `oauthArgs` and `token`.
 */
export const providerLoginCapabilitySchemaV10 = lazySchema(() =>
  z.object({
    oauthArgs: z.array(z.string()).nullable(),
    token: z.object({ vars: z.array(z.string()) }).nullable(),
  }),
);
export type ProviderLoginCapabilityV10 = z.infer<
  typeof providerLoginCapabilitySchemaV10
>;

/**
 * Freeze `codePaste` alongside the original two fields for v4–v6 lists and
 * @2.1 mutation echoes. The v6 → v7 bridge supplies `terminalLogin`.
 */
export const providerLoginCapabilitySchemaV40 = lazySchema(() =>
  z.object({
    oauthArgs: z.array(z.string()).nullable(),
    token: z.object({ vars: z.array(z.string()) }).nullable(),
    codePaste: z.object({}).nullable().catch(null),
  }),
);
export type ProviderLoginCapabilityV40 = z.infer<
  typeof providerLoginCapabilitySchemaV40
>;

/**
 * Keep the v7 preimage and v7.0 through v9.1 on these four fields. Add
 * capabilities to the live schema on a new minor. Fill them for old hosts
 * on the first hop whose target models them (9.1 → 9.2 for `remoteSafe`
 * and `selfOpensBrowser`). Check that target each time. Upgrade callbacks
 * chain by cast without reparsing, so earlier fills can be lost silently.
 */
export const providerLoginCapabilitySchemaV70 = lazySchema(() =>
  z.object({
    oauthArgs: z.array(z.string()).nullable(),
    token: z.object({ vars: z.array(z.string()) }).nullable(),
    codePaste: z.object({}).nullable().catch(null),
    terminalLogin: z.object({}).nullable().catch(null),
  }),
);
export type ProviderLoginCapabilityV70 = z.infer<
  typeof providerLoginCapabilitySchemaV70
>;

/**
 * A single logged-in profile (subscription) for a provider. See the
 * multi-profile decision log's "Profile model". `ambient` is the read-only,
 * host-adopted `~/.claude` / `~/.codex` login Traycer never writes to;
 * `managed` is a Traycer-owned, isolated config dir under
 * `~/.traycer/harness-accounts/<provider>/<profileId>/`.
 */
export const providerProfileKindSchema = lazySchema(() =>
  z.enum(["ambient", "managed"]),
);
export type ProviderProfileKind = z.infer<typeof providerProfileKindSchema>;

/**
 * Auth-mechanism discriminator. Only subscription OAuth logins ship in v1;
 * kept as a discriminator (not a bare boolean/omitted field) so a future
 * API-key profile type can be added as a new union variant without schema
 * surgery on `profiles[]` itself - see the decision log's "Auth types" row.
 */
export const providerProfileAuthTypeSchema = lazySchema(() =>
  z.enum(["oauth"]),
);
export type ProviderProfileAuthType = z.infer<
  typeof providerProfileAuthTypeSchema
>;

/**
 * Live provider identity resolved for display. Deliberately distinct from the
 * profile snapshot persisted on chat session anchors
 * (`persistence/epic/senders.ts`): `providers.list` is a host-local RPC
 * response (never cross-host/cross-collaborator replicated), so it is safe to
 * carry `email` here for display - the PII restriction only applies to
 * synced Y.Doc artifacts. See the decision log's PII scope.
 */
export const providerProfileIdentitySchema = lazySchema(() =>
  z.object({
    email: z.string().nullable(),
    tier: z.string().nullable(),
    accountUuid: z.string().nullable(),
  }),
);
export type ProviderProfileIdentity = z.infer<
  typeof providerProfileIdentitySchema
>;

/**
 * Derived from the same rate-limit gauge cache `usageUpdatedAt` reads from
 * (`rate-limit-gauge-cache.ts`'s `readProfileRateLimitStatus`) - a pure,
 * already-captured snapshot, never a fresh probe. `"unknown"` means no gauge
 * has been captured for this profile yet (never ran a turn, no active probe).
 * The GUI's rate-limit switch-prompt banner reads this to offer "Continue on
 * <profile>" among the provider's other non-limited profiles.
 */
export const providerProfileRateLimitStatusSchema = lazySchema(() =>
  z.enum(["ok", "near_limit", "hard_limit", "unknown"]),
);
export type ProviderProfileRateLimitStatus = z.infer<
  typeof providerProfileRateLimitStatusSchema
>;

export const PROVIDER_PROFILE_ACCENT_COLORS = [
  "#ef4444",
  "#f97316",
  "#f59e0b",
  "#84cc16",
  "#10b981",
  "#14b8a6",
  "#06b6d4",
  "#3b82f6",
  "#8b5cf6",
  "#a855f7",
  "#d946ef",
  "#ec4899",
] as const;

export const providerProfileAccentColorSchema = lazySchema(() =>
  z.enum(PROVIDER_PROFILE_ACCENT_COLORS),
);
export type ProviderProfileAccentColor = z.infer<
  typeof providerProfileAccentColorSchema
>;

// One near/at-limit rate-limit window on a profile, annotated with the model
// family it gates. `family` is a provider-reported token - "opus", "sonnet",
// a model-scoped bucket's display name ("Fable"), or an Antigravity group's
// name and description - matched by the GUI against the selected model's
// slug/label; `null` means a shared window that gates every model.
export const providerProfileRateLimitScopeSchema = lazySchema(() =>
  z.object({
    family: z.string().nullable(),
    severity: z.enum(["near_limit", "hard_limit"]),
  }),
);
export type ProviderProfileRateLimitScope = z.infer<
  typeof providerProfileRateLimitScopeSchema
>;

// Frozen `providers.list@7.0` profile row. Keep new profile fields off this
// shape; v8.0 is the first line that can represent eligibility.
const providerProfileShapeV70 = {
  profileId: lazySchema(() => z.string()),
  kind: providerProfileKindSchema,
  authType: providerProfileAuthTypeSchema,
  label: lazySchema(() => z.string()),
  auth: PROVIDER_AUTH_SCHEMA_V20,
  // Null until a login probe resolves it (e.g. a freshly created, not-yet-
  // authenticated profile).
  identity: lazySchema(() => providerProfileIdentitySchema.nullable()),
  // Epoch-ms the last passive (live-turn) or active (on-demand probe) usage
  // read landed for this profile; null before any read. Lets the usage
  // popover badge a gauge as stale without a background poll - see the
  // decision log's "Usage data". Describes the age of the READING the host
  // holds, so a probe that failed transiently (timeout, connection, usage
  // fetch) does NOT advance it - it is not evidence that anything was read.
  usageUpdatedAt: lazySchema(() => z.number().nullable()),
  // `.catch("unknown")` tolerates old host builds that predate this field.
  rateLimitStatus: lazySchema(() =>
    providerProfileRateLimitStatusSchema.catch("unknown"),
  ),
  // The windows behind `rateLimitStatus`, per model family (see the scope
  // schema above), so the composer can scope its switch prompt to the selected
  // model instead of warning profile-wide. `null` = no per-scope data: an old
  // host build that predates this field (via `.catch(null)`, same guard as
  // `accentColor`) or a profile whose gauge has never been read / has gone
  // stale - consumers fall back to the profile-level `rateLimitStatus`. An
  // empty array means "read fine, nothing limited".
  rateLimitLimitedScopes: lazySchema(() =>
    z.array(providerProfileRateLimitScopeSchema).nullable().catch(null),
  ),
  // Set when this profile's resolved identity (accountUuid, or email
  // fallback) matches another active profile of the same provider (including
  // ambient) - the id of that other profile. Duplicates are warned, never
  // blocked (see the decision log's "Identity key" row); the GUI renders
  // "same account as <label>".
  duplicateOfProfileId: lazySchema(() => z.string().nullable().catch(null)),
  // Only ever non-null on the ambient profile entry historically. Current
  // hosts always project `null`: the GUI no longer renders ambient identity
  // drift. The field stays on the wire so older peers still parse. Dismissal
  // via `acknowledgeAmbientDrift` remains a no-op-capable host action for
  // those older clients.
  ambientDriftNotice: lazySchema(() =>
    z
      .object({
        previousEmail: z.string().nullable(),
        changedAt: z.number(),
      })
      .nullable()
      .catch(null),
  ),
  // Deterministic per-profile accent color (hex), assigned by the host from a
  // fixed palette and optionally overridden by the user. `.catch(null)`
  // tolerates old host builds that predate this field; the GUI falls back to
  // its own deterministic palette hash of `profileId`.
  accentColor: lazySchema(() =>
    providerProfileAccentColorSchema.nullable().catch(null),
  ),
  // Present when this active profile's accountUuid matches a removed profile.
  // The add-profile naming step uses it to explain the preselected color
  // suggestion without exposing tombstone rows in normal selection surfaces.
  reusedTombstone: lazySchema(() =>
    z
      .object({
        label: z.string(),
        // Same forward-compat guard as the profile-level `accentColor` above:
        // a single out-of-palette color here must degrade to null, not throw -
        // otherwise the array-level `.catch([])` on `profiles` below would wipe
        // every profile for this provider on an older client.
        accentColor: providerProfileAccentColorSchema.nullable().catch(null),
      })
      .nullable()
      .optional(),
  ),
} as const;

export const providerProfileSchemaV70 = lazySchema(() =>
  z.object(providerProfileShapeV70),
);

/**
 * Whether this profile authenticates with a pasted API key, and whether one is
 * stored - never the key itself, which has no wire representation in either
 * direction (`providers.setProfileApiKey` carries it inbound and nothing
 * carries it back).
 *
 * `supported` is a property of the PROVIDER-and-kind pair, not of the account:
 * a provider whose key method exists only for Traycer-owned profile
 * directories reports `false` on its ambient row, because writing the method
 * selection there would reconfigure a directory shared with the user's other
 * clients. So a client must gate its paste form on this flag and not on the
 * provider id.
 */
export const providerProfileApiKeyStateSchema = lazySchema(() =>
  z.object({
    supported: z.boolean(),
    configured: z.boolean(),
  }),
);
export type ProviderProfileApiKeyState = z.infer<
  typeof providerProfileApiKeyStateSchema
>;

export const providerProfileSchema = lazySchema(() =>
  z.object({
    ...providerProfileShapeV70,
    // Host-wide eligibility. Old supporting decoders treat an omitted legacy
    // field as enabled; older protocol lines omit disabled rows entirely.
    enabled: z.boolean().default(true).catch(true),
    // Per-profile API-key state (see the schema above). Same forward-compat
    // shape as `launchCommand` below - `.catch(null).optional()`, so a host that
    // predates the field degrades to "no key method here" rather than throwing
    // and tripping the array-level `.catch([])` on `profiles`, which would wipe
    // every profile for this provider. Null and absent both mean unknown, and a
    // client renders no paste form for either.
    apiKey: providerProfileApiKeyStateSchema.nullable().catch(null).optional(),
    // Copyable command for opening this managed account directly in its CLI.
    // The host owns the absolute config path and shell quoting; ambient rows and
    // hosts that predate this field omit it. Keep the v8.0 shape frozen.
    launchCommand: z
      .object({
        command: z.string(),
        shell: z.enum(["posix", "powershell"]),
      })
      .nullable()
      .catch(null)
      .optional(),
  }),
);
/**
 * Unknown row discriminators (record version or readability) fail closed for
 * the whole row. Unknown additive leaf facts fall back at their own field,
 * preserving the rest of the inventory entry.
 */
export function buildUnreadableProviderProfile(input: {
  readonly profileId: string;
  readonly label: string;
  readonly kind: ProviderProfileKind;
  readonly reason: string;
}) {
  return {
    profileId: input.profileId,
    label: input.label,
    kind: input.kind,
    authType: "oauth" as const,
    auth: UNKNOWN_PROVIDER_AUTH,
    identity: null,
    usageUpdatedAt: null,
    rateLimitStatus: "unknown" as const,
    rateLimitLimitedScopes: null,
    duplicateOfProfileId: null,
    ambientDriftNotice: null,
    accentColor: null,
    enabled: false,
    readability: { kind: "unreadable" as const, reason: input.reason },
  };
}

export const managedProfileDeliveryRefusalSchema = lazySchema(() =>
  z.enum([
    "no-custody-kind",
    "credential-unusable",
    "credential-account-mismatch",
    "team-material-off-computers",
    "sandbox-placeholder-only",
  ]),
);
export type ManagedProfileDeliveryRefusal = z.infer<
  typeof managedProfileDeliveryRefusalSchema
>;

/**
 * `needs-sign-in`: only a sign-in restores it; `waiting`: it may resolve by itself. A
 * removed account is never a row: the envelope's `removedProfiles` carries it.
 */
export const providerProfilePersonNoticeSchema = lazySchema(() =>
  z.enum(["needs-sign-in", "waiting"]),
);
export type ProviderProfilePersonNotice = z.infer<
  typeof providerProfilePersonNoticeSchema
>;

function unreadableProjectedProfile(input: unknown) {
  const row = typeof input === "object" && input !== null ? input : {};
  return buildUnreadableProviderProfile({
    profileId:
      "profileId" in row && typeof row.profileId === "string"
        ? row.profileId
        : "unreadable",
    label:
      "label" in row && typeof row.label === "string"
        ? row.label
        : "Unreadable profile",
    kind: "managed",
    reason: "Profile row uses an unsupported or invalid shape",
  });
}

/** The 10.9 and 10.10 row, so no 10.11 key reaches an older reader. */
const providerProfileProjectionObjectSchemaV1010 = lazySchema(() =>
  providerProfileSchema.extend({
    recordVersion: z.literal(1).optional(),
    credentialIdentity: credentialIdentitySchema.optional().catch(undefined),
    credentialHome: credentialHomeSchema.optional().catch(undefined),
    environmentProfileId: z.string().nullable().optional(),
    deliveryRefusal: managedProfileDeliveryRefusalSchema
      .nullable()
      .catch(null)
      .optional(),
    presence: z
      .discriminatedUnion("kind", [
        z.object({
          kind: z.literal("admitted"),
          bindingVersion: credentialVersionSchema,
        }),
        z.object({
          kind: z.literal("revoking"),
          cause: environmentPresenceCauseSchema.nullable().catch(null),
        }),
        z.object({ kind: z.literal("no-home") }),
        z.object({ kind: z.literal("placeholder-only") }),
      ])
      .optional()
      .catch(undefined),
    readability: z
      .object({
        kind: z.enum(["readable", "unreadable"]),
        reason: z.string().nullable(),
      })
      .optional(),
  }),
);

/** Frozen 10.10 read projection: a future row is one disabled, explained row. */
const providerProfileProjectionSchemaV1010 = lazySchema(() =>
  providerProfileProjectionObjectSchemaV1010.catch((context) =>
    unreadableProjectedProfile(context.input),
  ),
);

export const ANTIGRAVITY_LOGIN_METHODS = [
  "oauth-personal",
  "agent-platform",
] as const;

export const antigravityLoginMethodSchema = lazySchema(() =>
  z.enum(ANTIGRAVITY_LOGIN_METHODS),
);
export type AntigravityLoginMethod = z.infer<
  typeof antigravityLoginMethodSchema
>;

/** Frozen 10.11..10.17 read projection, before 10.18 added per-profile `antigravityAuthMethod`. */
const providerProfileProjectionObjectSchemaV1015 = lazySchema(() =>
  providerProfileProjectionObjectSchemaV1010.extend({
    // The ids of its folded duplicates, so a chat, bot or interview pinned to one finds it.
    aliases: z.array(z.string().min(1)).optional().catch(undefined),
    personNotice: providerProfilePersonNoticeSchema
      .nullable()
      .optional()
      .catch(undefined),
    // Whether this computer's Terminal login is this row's account.
    terminalOnThisComputer: z.boolean().optional().catch(undefined),
    // Empty once a person has chosen one (`providers.answerProfileName`).
    otherNames: z.array(z.string().min(1)).optional().catch(undefined),
  }),
);

const providerProfileProjectionSchemaV1015 = lazySchema(() =>
  providerProfileProjectionObjectSchemaV1015.catch((context) =>
    unreadableProjectedProfile(context.input),
  ),
);

/**
 * Read projection: a future row is one disabled, explained row, never a lost
 * inventory.
 *
 * Keep 10.11+ projection fields out of mutation echoes and earlier lines.
 * Each additive field has its own fallback.
 */
export const providerProfileProjectionSchema = lazySchema(() =>
  providerProfileProjectionObjectSchemaV1015
    .extend({
      antigravityAuthMethod: antigravityLoginMethodSchema
        .nullable()
        .optional()
        .catch(undefined),
    })
    .catch((context) => unreadableProjectedProfile(context.input)),
);
export type ProviderProfile = z.infer<typeof providerProfileProjectionSchema>;

export function isProfileEnabled(profile: {
  readonly enabled?: boolean;
}): boolean {
  return profile.enabled !== false;
}

/** The named row resolves an account; a brokered sign-out reaches every home for it. */
export const providersSignOutProfileRequestSchema = lazySchema(() =>
  z.object({ providerId: providerIdSchema, profileId: z.string().min(1) }),
);
export const providersSignOutProfileResponseSchema = lazySchema(() =>
  z.object({ signedOut: z.literal(true) }),
);
export type ProvidersSignOutProfileRequest = z.infer<
  typeof providersSignOutProfileRequestSchema
>;
export type ProvidersSignOutProfileResponse = z.infer<
  typeof providersSignOutProfileResponseSchema
>;

/** Sets the name on every computer and clears `otherNames`; the current name is allowed. */
export const providersAnswerProfileNameRequestSchema = lazySchema(() =>
  z.object({
    providerId: providerIdSchema,
    profileId: z.string().min(1),
    // The same bounds as a rename's label.
    label: z.string().min(1).max(64),
  }),
);
export type ProvidersAnswerProfileNameRequest = z.infer<
  typeof providersAnswerProfileNameRequestSchema
>;

/** The name the account uses after the call, so a caller can show it without another read. */
export const providersAnswerProfileNameResponseSchema = lazySchema(() =>
  z.object({ label: z.string() }),
);
export type ProvidersAnswerProfileNameResponse = z.infer<
  typeof providersAnswerProfileNameResponseSchema
>;

export const providersSetProfileEnabledRequestSchema = lazySchema(() =>
  z.object({
    providerId: providerIdSchema,
    profileId: z.string(),
    enabled: z.boolean(),
  }),
);
export type ProvidersSetProfileEnabledRequest = z.infer<
  typeof providersSetProfileEnabledRequestSchema
>;

/**
 * Replacing credentials for the same account can keep its binding. A local
 * write must compare both versions from the list, even after confirmation.
 */
const localVersionSchema = lazySchema(() =>
  z.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
);
const localWriteGuardSchema = lazySchema(() =>
  z.object({
    expectedLocalBindingVersion: localVersionSchema.optional(),
    expectedLocalMaterialRevision: localVersionSchema.optional(),
  }),
);

function completeLocalGuard(
  guard: z.infer<typeof localWriteGuardSchema>,
): boolean {
  return (
    (guard.expectedLocalBindingVersion === undefined) ===
    (guard.expectedLocalMaterialRevision === undefined)
  );
}

export const providersSetProfileEnabledRequestSchemaV11 = lazySchema(() =>
  providersSetProfileEnabledRequestSchema
    .extend(localWriteGuardSchema.shape)
    .refine(completeLocalGuard),
);
export type ProvidersSetProfileEnabledRequestV11 = z.infer<
  typeof providersSetProfileEnabledRequestSchemaV11
>;

export const providersSetProfileEnabledResponseSchema = lazySchema(() =>
  z.object({
    profileId: z.string(),
    enabled: z.boolean(),
  }),
);
export type ProvidersSetProfileEnabledResponse = z.infer<
  typeof providersSetProfileEnabledResponseSchema
>;

/**
 * Store an API key against ONE profile.
 *
 * Deliberately a new method rather than a `profileId` on the released
 * `providers.setApiKey`: that method has shipped, so a request field is
 * projected AWAY when the peer is on its released line, and a
 * key meant for one managed account would land in the provider-wide store and
 * authenticate every other profile with it. A scope that must not be lost in
 * translation cannot ride as a field on a released request - it has to be the
 * thing being called. (Same reasoning as `providers.setEnabled@2.1`'s
 * `profileAction` in reverse: folding on is right when losing the field
 * degrades to today's behavior, and wrong when it silently widens.)
 *
 * The key is write-only across the wire: no response, state field or list
 * response ever returns it, and `providerProfileApiKeyStateSchema` carries
 * only whether one is stored.
 */
export const providersSetProfileApiKeyRequestSchema = lazySchema(() =>
  z.object({
    providerId: providerIdSchema,
    profileId: z.string(),
    // `min(1)` rather than an empty-string clear: an empty paste is a slip, and
    // an accidental credential deletion is not a recoverable one. Clearing is
    // `providers.clearProfileApiKey`, which the caller has to mean.
    apiKey: z.string().min(1),
  }),
);
export type ProvidersSetProfileApiKeyRequest = z.infer<
  typeof providersSetProfileApiKeyRequestSchema
>;

export const providersSetProfileApiKeyResponseSchema = lazySchema(() =>
  z.object({
    profileId: z.string(),
    apiKey: providerProfileApiKeyStateSchema,
  }),
);
export type ProvidersSetProfileApiKeyResponse = z.infer<
  typeof providersSetProfileApiKeyResponseSchema
>;

export const providersClearProfileApiKeyRequestSchema = lazySchema(() =>
  z.object({
    providerId: providerIdSchema,
    profileId: z.string(),
  }),
);
export type ProvidersClearProfileApiKeyRequest = z.infer<
  typeof providersClearProfileApiKeyRequestSchema
>;

export const providersClearProfileApiKeyResponseSchema = lazySchema(() =>
  z.object({
    profileId: z.string(),
    apiKey: providerProfileApiKeyStateSchema,
  }),
);
export type ProvidersClearProfileApiKeyResponse = z.infer<
  typeof providersClearProfileApiKeyResponseSchema
>;

/**
 * Fold-in for profile rename/remove/recolor/acknowledgeAmbientDrift, carried
 * on `providers.setEnabled`'s request (see that method's `@2.1` contract in
 * `registry.ts` for why these live here instead of standalone
 * `providers.renameProfile` / `removeProfile` / `recolorProfile` /
 * `acknowledgeAmbientDrift` methods - a new top-level method name is
 * handshake-fatal against an already-released peer, see
 * `released-surface-compat.test.ts`).
 *
 * Rename/recolor apply to managed profiles and the ambient profile sentinel;
 * remove remains managed-only. `acknowledgeAmbientDrift` durably clears the
 * ambient profile's pending
 * `ambientDriftNotice`. Current GUI never sends it (no drift UI); the
 * variant stays so older clients can still ack. No `profileId`:
 * each provider has one ambient identity. @2.1 is frozen, so additional
 * fields need a new minor.
 */
export const providerProfileActionSchema = lazySchema(() =>
  z.discriminatedUnion("type", [
    z.object({
      type: z.literal("rename"),
      profileId: z.string(),
      // Capped so an arbitrarily long/hostile label (durability audit B6)
      // can't bloat the registry file or break layout downstream.
      label: z.string().min(1).max(64),
    }),
    z.object({
      type: z.literal("remove"),
      profileId: z.string(),
    }),
    z.object({
      type: z.literal("recolor"),
      profileId: z.string(),
      accentColor: providerProfileAccentColorSchema,
    }),
    z.object({
      type: z.literal("acknowledgeAmbientDrift"),
    }),
  ]),
);
export type ProviderProfileAction = z.infer<typeof providerProfileActionSchema>;

/**
 * The key of the environment's `managed_profile` item after `<harnessId>:`, which the
 * app reads from authn and states only when exactly one item carries it; a host may
 * say which profile, never the key. Null for this computer's own profile or a caller
 * older than 2.2: either way the app expects no proposal.
 */
const environmentProfileIdStatementSchema = lazySchema(() =>
  z.string().min(1).nullable(),
);

/** `providers.setEnabled@2.2`'s profile action: rename and recolor name the environment profile. */
export const providerProfileActionSchemaV22 = lazySchema(() =>
  z.discriminatedUnion("type", [
    z.object({
      type: z.literal("rename"),
      profileId: z.string(),
      label: z.string().min(1).max(64),
      /** Null for an older caller or a profile only on this computer; both map to `local_only`. */
      environmentProfileId: environmentProfileIdStatementSchema,
    }),
    z.object({
      type: z.literal("remove"),
      profileId: z.string(),
    }),
    z.object({
      type: z.literal("recolor"),
      profileId: z.string(),
      accentColor: providerProfileAccentColorSchema,
      /** Null for an older caller or a profile only on this computer; both map to `local_only`. */
      environmentProfileId: environmentProfileIdStatementSchema,
    }),
    z.object({
      type: z.literal("acknowledgeAmbientDrift"),
    }),
  ]),
);
export type ProviderProfileActionV22 = z.infer<
  typeof providerProfileActionSchemaV22
>;

/** macOS versions are display-only facts supplied by the executing host. */
export const providerMacosVersionSchema = lazySchema(() =>
  z
    .string()
    .max(32)
    .regex(/^\d+\.\d+(?:\.\d+)?$/),
);

/** Managed, settled launch and per-version floors are independent verdicts. */
export const providerMacosRequirementSchema = lazySchema(() =>
  z.object({
    runningMacos: providerMacosVersionSchema,
    managed: z.object({ requiredMacos: providerMacosVersionSchema }).nullable(),
    launch: z.object({ requiredMacos: providerMacosVersionSchema }).nullable(),
    refusedVersions: z
      .array(
        z.object({
          version: z.string(),
          requiredMacos: providerMacosVersionSchema,
        }),
      )
      .catch([]),
  }),
);
export type ProviderMacosRequirement = z.infer<
  typeof providerMacosRequirementSchema
>;

/**
 * One Managed row of a provider that ships more than one managed line. Each
 * line is its own pack, so the install state and the version panel are the
 * line's own, with the same meanings (and the same tolerant decoding) as the
 * provider-level fields of those names.
 */
export const providerManagedLineSchema = lazySchema(() =>
  z.object({
    line: opencodeLineSchema,
    candidate: providerCliCandidateSchema.extend({
      kind: z.literal("bundled"),
    }),
    packId: z.string().nullable().catch(null),
    managedInstallState: providerManagedInstallStateSchema
      .nullable()
      .catch(null),
    managedVersions: providerManagedVersionsSchema.nullable().catch(null),
    managedVersionsUnavailable: providerManagedVersionsUnavailableSchema
      .nullable()
      .catch(null),
  }),
);
export type ProviderManagedLine = z.infer<typeof providerManagedLineSchema>;

export const providerSettingProvenanceSchema = lazySchema(() =>
  z.enum(["host_override", "environment", "local", "default"]),
);
export type ProviderSettingProvenance = z.infer<
  typeof providerSettingProvenanceSchema
>;

export const providerOptionsProvenanceSchema = lazySchema(() =>
  z.union([
    providerSettingProvenanceSchema,
    z.object({
      nativeSubagents: providerSettingProvenanceSchema.optional(),
      nativeMemory: providerSettingProvenanceSchema.optional(),
      claudeArtifacts: providerSettingProvenanceSchema.optional(),
      claudeAgentLaunchNativeMemory: providerSettingProvenanceSchema.optional(),
      claudeAgentLaunchLeanSkills: providerSettingProvenanceSchema.optional(),
      claudeSessionNameTemplate: providerSettingProvenanceSchema.optional(),
      catalogProbeTimeoutSeconds: providerSettingProvenanceSchema.optional(),
    }),
  ]),
);
export type ProviderOptionsProvenance = z.infer<
  typeof providerOptionsProvenanceSchema
>;

export const providerCliStateProvenanceSchema = lazySchema(() =>
  z.object({
    enabled: providerSettingProvenanceSchema.optional(),
    selected: providerSettingProvenanceSchema.optional(),
    autoJudge: providerSettingProvenanceSchema.optional(),
    options: providerOptionsProvenanceSchema.optional(),
    envOverrides: z
      .record(z.string().min(1), providerSettingProvenanceSchema)
      .optional(),
    hiddenModelProviders: z
      .record(z.string().min(1), providerSettingProvenanceSchema)
      .optional(),
  }),
);
export type ProviderCliStateProvenance = z.infer<
  typeof providerCliStateProvenanceSchema
>;

const providerCliStateBaseShape = {
  // List-only, first published by providers.list@10.2. Older hosts omit it;
  // malformed future values degrade quietly without dropping the provider.
  macosRequirement: lazySchema(() =>
    providerMacosRequirementSchema.nullable().catch(null).optional(),
  ),
  // A detection-based seed needs confirmed authentication. Passive probes
  // can update the GUI harness row's `authStatus` without changing a stored
  // `enabled` choice. Use `providers.setEnabled` to toggle it.
  enabled: lazySchema(() => z.boolean()),
  disabledBy: lazySchema(() => providerDisabledBySchema.nullable()),
  selected: providerSelectionSchema,
  candidates: lazySchema(() => z.array(providerCliCandidateSchema)),
  authPending: lazySchema(() => z.boolean()),
  checkedAt: lazySchema(() => z.number().nullable()),
  apiKey: providerApiKeyStateSchema,
  // The launch arguments of the retired terminal agents. A 2.0 host always
  // sends "": the field stays because released clients require it.
  terminalAgentArgs: lazySchema(() => z.string().catch("")),
  // Which classifier decides this provider's `auto`-mode approvals. Persisted
  // in `provider-overrides.json` and written by
  // `providers.setAutoJudge`; this is the READ half, without which the
  // Providers > General switch could not show its own stored value after a
  // reload.
  // Keep an older host's omission distinct from a verdict. A schema default
  // would also require the key in output literals. Readers use
  // `state.autoJudge ?? "traycer"`.
  autoJudge: lazySchema(() => autoJudgeKindSchema.optional()),
  // Whether this provider's agents may spawn the provider's OWN built-in
  // subagents (Claude's `Agent` tool, Codex's multi-agent feature, OpenCode's
  // `task`, ...). `false` turns that tool off for the session where the
  // provider has a switch for it, and steers the model to Traycer agents
  // everywhere; written by `providers.setNativeSubagents`, first published by
  // `providers.list@10.5`. `.optional()` for the reasons `autoJudge` gives:
  // absent is "host too old to say", and readers spell the `true` default
  // themselves (`nativeSubagents ?? true`).
  nativeSubagents: lazySchema(() => z.boolean().optional()),
  // Per-provider environment overrides applied when the host spawns this
  // provider's harness. Sorted by key for stable rendering; `[]` when unset.
  envOverrides: lazySchema(() => z.array(providerEnvOverrideSchema).catch([])),
  // Login/re-auth options for this provider. Null for providers that have no
  // supported login flow (cursor, traycer) or where login capability is not
  // yet modelled. `.catch(null)` tolerates old host builds that omit the field.
  loginCapability: lazySchema(() =>
    providerLoginCapabilitySchema.nullable().catch(null),
  ),
  // True while the host's shell-env probe for this provider is still running
  // in the background (e.g. PATH binary discovery or env-sourced API key
  // lookup). The client re-fetches until it flips false. A pending row always
  // carries `available: false` semantically (don't trust candidates/auth yet).
  // `.catch(false)` tolerates old host builds that omit the field — old
  // behavior treats every verdict as final, which is correct for old hosts.
  availabilityPending: lazySchema(() => z.boolean().catch(false)),
  // Per-profile rows for this provider: the ambient login plus any
  // Traycer-managed subscriptions. `[]` for providers that don't support the
  // multi-profile capability (gated per-adapter, see the decision log's
  // rollout row). The field ships with the v4.0 line: hosts on older lines
  // never send it and the v3→v4 upgrade bridge fills `profiles: []` ("old
  // host never had this feature"), with `.catch([])` kept as parse-time
  // hardening. UI affordances only appear once a provider has 2+ rows
  // (progressive disclosure).
  profiles: lazySchema(() => z.array(providerProfileSchema).catch([])),
  // Optional for older host literals. Malformed values parse as null.
  // For null or omission (including providers outside the registry), fall
  // back to the bundled candidate's `available` flag.
  managedInstallState: lazySchema(() =>
    providerManagedInstallStateSchema.nullable().catch(null).optional(),
  ),
  // Aggregated, direction-free "other sessions differ" signal - see
  // `providerVersionVisibilitySchema`. Null/undefined/zero all mean nothing to
  // show; see `managedInstallState` above for why the field is `.optional()`
  // on top of `.catch(null)`.
  versionVisibility: lazySchema(() =>
    providerVersionVisibilitySchema.nullable().catch(null).optional(),
  ),
  // Live update advisory. Hosts without live updates may omit it or send
  // null, as for `managedInstallState`.
  advisory: lazySchema(() =>
    providerAdvisorySchema.nullable().catch(null).optional(),
  ),
  // Whether the host resolved a runnable CLI binary for this provider - the
  // SAME `resolveEffectiveCliIdentity(...).path !== null` that decides whether
  // `applyBinaryAbsentGate` strips this provider's CLI-routed write verbs from
  // `nativeCapabilities`. False means those verbs were subtracted, and the UI
  // owes the user a reason: without it a binary-less amp shows an MCP tab with
  // no Add button, no Delete and no auth actions, and nothing anywhere saying
  // why.
  //
  // Deliberately NOT derived client-side from `candidates`. The resolver's
  // fallback order (selected custom -> bundled -> PATH, each only if
  // `available`) is not the same question as "is any candidate available" - an
  // available-but-unselected custom path satisfies the second and not the
  // first - and re-deriving host resolution rules in the renderer is precisely
  // the drift this field exists to stop.
  //
  // `.catch(true).optional()` for the reason `managedInstallState` is optional,
  // with `true` as the quiet default: an old host omits the key, and assuming
  // "resolved" reproduces today's exact behavior (no notice) rather than
  // accusing every provider on an old host of a missing binary.
  cliBinaryResolved: lazySchema(() => z.boolean().catch(true).optional()),
  // ── v7.0 fields ────────────────────────────────────────────────────────
  // Reparsing as v6 strips the unmodeled v7 fields. Freeze released shapes
  // before extending this one. Preserve the deep snapshots in
  // `__tests__/__fixtures__/frozen-catalog-lines.ts`.
  //
  // Which pack (if any) serves this provider's managed binary. Null means the
  // provider has no managed pack on this host - the store is unmanaged, or the
  // staged bundled -> managed rollout has not cut this provider over. It is
  // the join key for everything per-pack: providers sharing a pack report the
  // SAME `packId` and the same `managedVersions`, and the client renders one
  // shared panel rather than N panels that would each mutate the same cell.
  packId: lazySchema(() => z.string().nullable().catch(null).optional()),
  // The per-pack version manager - see `providerManagedVersionsSchema`. Null
  // whenever `packId` is null, and also when the host has a pack but no
  // channel knowledge to describe it with.
  managedVersions: lazySchema(() =>
    providerManagedVersionsSchema.nullable().catch(null).optional(),
  ),
  // Why `managedVersions` is null, when the reason is worth showing. Carried
  // as a SIBLING rather than folded into `managedVersions` as a union member
  // on purpose: that field's `.catch(null)` exists to collapse the whole panel
  // on a parse error, and a union would let the same catch swallow the reason
  // too - reintroducing exactly the silence this field exists to remove.
  //
  // Both null is a real and correct combination: this provider has no managed
  // pack. When both are somehow non-null the panel wins, since a renderable
  // panel is strictly more useful than an explanation of its absence.
  managedVersionsUnavailable: lazySchema(() =>
    providerManagedVersionsUnavailableSchema.nullable().catch(null).optional(),
  ),
  // What the next execute would resolve to - see `providerNextRunBinarySchema`.
  // Null when the host could not resolve any runnable binary, which is the
  // same condition `cliBinaryResolved: false` reports.
  nextRunBinary: lazySchema(() =>
    providerNextRunBinarySchema.nullable().catch(null).optional(),
  ),
  // One entry per managed line this provider offers, for a provider with more
  // than one (OpenCode); absent or `[]` otherwise. When present, the client
  // renders these as its Managed rows and ignores the `bundled` candidate,
  // which stays in `candidates` for clients below `providers.list@10.6`. It is
  // a new KEY rather than a second `bundled` candidate because a within-major
  // re-parse strips a key but cannot drop an array element: a second candidate
  // would reach every older client as a second, indistinguishable Managed row.
  managedLines: lazySchema(() =>
    z.array(providerManagedLineSchema).catch([]).optional(),
  ),
  // Whether existing chats follow the stored selection's line: true when a
  // caller on `providers.setSelection@2.3` saved the selection as it is now.
  // A Settings Managed row is checked only when this is true. Absent reads as
  // false, which is every host below `providers.list@10.7`.
  chatsFollow: lazySchema(() => z.boolean().optional()),
  // Whether this provider's own memory feature is left as the provider ships
  // it for sessions Traycer launches. `false` is the user's choice that
  // Traycer turns the provider's memory off at launch - both the recall of
  // existing memories and the writing of new ones - for the sessions it
  // starts; written by `providers.setNativeMemory`, first published by
  // `providers.list@10.8`. `.optional()` for the reasons `autoJudge` gives:
  // absent is "host too old to say", and readers spell the `true` default
  // themselves (`nativeMemory ?? true`).
  //
  // `true` means Traycer applies NO memory override, not that the provider
  // has memories switched on: a provider whose own default is off stays off.
  // Nothing here is a statement about saved memory files, which both values
  // leave alone.
  nativeMemory: lazySchema(() => z.boolean().optional()),
  // Whether this host can actually enforce the switch above for this
  // provider. The client renders the control only when this is true, so a
  // provider with no memory contract Traycer can drive shows no switch at all
  // rather than one that would silently do nothing.
  //
  // A separate key rather than a `null` arm on `nativeMemory`, because the two
  // facts fail in opposite directions and a reader must not have to guess
  // which an absent value meant: absent `nativeMemory` is "host too old to
  // say what the user chose", absent `nativeMemorySupported` is "host too old
  // to say whether it can be enforced" - and the second is the one that must
  // hide the control.
  nativeMemorySupported: lazySchema(() => z.boolean().optional()),
  // The upstream model providers (OpenCode's own provider ids, the
  // `openCodeProviderId` its catalog rows carry) whose models Traycer's model
  // pickers leave out. Visibility only: the catalog still lists them, a chat
  // already on one keeps it, and nothing is written to OpenCode's config.
  // Written one id at a time by `providers.setModelProviderHidden`, first
  // published by `providers.list@10.10`, and present only on the row of a
  // provider with a Model Providers tab - so absent means "host too old" there
  // and "not applicable" everywhere else, and readers spell the `[]` default
  // themselves.
  hiddenModelProviders: lazySchema(() => z.array(z.string().min(1)).optional()),
  // Per-field source provenance (`host_override` | `environment` | `local` |
  // `default`), first published by `providers.list@10.21` as a single optional
  // sibling object so `enabled`, `autoJudge` and `hiddenModelProviders` keep
  // their released wire types unchanged.
  provenance: lazySchema(() => providerCliStateProvenanceSchema.optional()),
};

const providerCliStateBaseShapeV10 = {
  enabled: lazySchema(() => z.boolean()),
  disabledBy: lazySchema(() => providerDisabledBySchema.nullable()),
  selected: providerSelectionSchemaV10,
  candidates: lazySchema(() => z.array(providerCliCandidateSchema)),
  authPending: lazySchema(() => z.boolean()),
  checkedAt: lazySchema(() => z.number().nullable()),
  apiKey: providerApiKeyStateSchema,
  terminalAgentArgs: lazySchema(() => z.string().catch("")),
  envOverrides: lazySchema(() => z.array(providerEnvOverrideSchema).catch([])),
  loginCapability: lazySchema(() =>
    providerLoginCapabilitySchemaV10.nullable().catch(null),
  ),
};

// Hand-pin v2 independently of the live shape. Its non-strict object must
// strip `profiles` on downgrade to keep emails and labels off the v2 wire.
const providerCliStateBaseShapeV20 = {
  enabled: lazySchema(() => z.boolean()),
  disabledBy: lazySchema(() => providerDisabledBySchema.nullable()),
  selected: providerSelectionSchemaV10,
  candidates: lazySchema(() => z.array(providerCliCandidateSchema)),
  authPending: lazySchema(() => z.boolean()),
  checkedAt: lazySchema(() => z.number().nullable()),
  apiKey: providerApiKeyStateSchema,
  terminalAgentArgs: lazySchema(() => z.string().catch("")),
  envOverrides: lazySchema(() => z.array(providerEnvOverrideSchema).catch([])),
  loginCapability: lazySchema(() =>
    providerLoginCapabilitySchemaV10.nullable().catch(null),
  ),
  availabilityPending: lazySchema(() => z.boolean().catch(false)),
};

/**
 * Provider list row through 10.12. Mutation echoes use their own frozen shape.
 */
const providerCliStateSchemaV1012Preimage = lazySchema(() =>
  z
    .object({
      providerId: providerIdSchema,
      ...providerCliStateBaseShape,
      auth: PROVIDER_AUTH_SCHEMA_V20,
      nativeCapabilities: providerNativeCapabilitiesSchema.catch(
        DEFAULT_PROVIDER_NATIVE_CAPABILITIES,
      ),
    })
    .omit({ provenance: true }),
);
/** List-only record routing; absent means the computer reports legacy key custody. */
export const providerCliStateSchemaV1015Preimage = lazySchema(() =>
  providerCliStateSchemaV1012Preimage.extend({
    apiKey: providerApiKeyStateSchema.extend({
      recordEnvironmentId: z.string().min(1).nullable().optional(),
    }),
  }),
);

/** Frozen 10.16..10.17 provider row, before 10.18 added `antigravityCli`. */
const providerCliStateSchemaV1017Preimage = lazySchema(() =>
  providerCliStateSchemaV1015Preimage.extend({
    // True when this row projects Antigravity's `agy` CLI picker table
    // (`antigravity-cli` pack, PATH `agy`, custom `agy` paths) rather than the
    // legacy `agy_acp_server` table (`false`, e.g. on a team computer even when
    // `packId` is `null`); absent on older hosts and on every other provider row.
    antigravityCliPicker: z.boolean().optional(),
  }),
);

/** Frozen 10.18..10.20 provider row, before 10.21 added `provenance`. */
const providerCliStateSchemaV1018Preimage = lazySchema(() =>
  providerCliStateSchemaV1017Preimage.extend({
    antigravityCli: z
      .object({
        path: z.string().min(1),
        version: z.string().min(1),
      })
      .nullable()
      .optional()
      .catch(undefined),
  }),
);

/** List-only record routing, the CLI picker flag, the observed Antigravity CLI, and sibling provenance. */
const providerCliStateSchemaV1021Preimage = lazySchema(() =>
  providerCliStateSchemaV1018Preimage.extend({
    provenance: providerCliStateBaseShape.provenance,
  }),
);
export const providerCliStateSchema = providerCliStateSchemaV1021Preimage;
export type ProviderCliState = z.infer<typeof providerCliStateSchema>;

/**
 * 10.8 and 10.9 share a row. Only the envelope and profile projection grew
 * in 10.9. `hiddenModelProviders` arrived in 10.10.
 */
const providerCliStateSchemaV109 = lazySchema(() =>
  providerCliStateSchemaV1012Preimage.omit({ hiddenModelProviders: true }),
);

/**
 * 10.7 inherits the 10.9 freeze and excludes 10.8's native memory fields.
 */
const providerCliStateSchemaV107 = lazySchema(() =>
  providerCliStateSchemaV109.omit({
    nativeMemory: true,
    nativeMemorySupported: true,
  }),
);

/**
 * Derive 10.6 from the next frozen row so live additions cannot widen
 * older lines. `chatsFollow` arrived in 10.7.
 */
const providerCliStateSchemaV106 = lazySchema(() =>
  providerCliStateSchemaV107.omit({ chatsFollow: true }),
);

/**
 * 10.6 added both `managedLines` and `line` on bundled selections.
 * Restore the older selection shape too for 10.5.
 */
const providerCliStateSchemaV105 = lazySchema(() =>
  providerCliStateSchemaV106
    .omit({ managedLines: true })
    .extend({ selected: providerSelectionSchemaV10 }),
);

/**
 * Exclude 10.5's `nativeSubagents` from 9.1 and 10.0–10.4 preimages.
 * `frozen-catalog-lines.test.ts` checks each serialized shape.
 */
const providerCliStateSchemaBeforeNativeSubagents = lazySchema(() =>
  providerCliStateSchemaV105.omit({ nativeSubagents: true }),
);

/**
 * The profile row `providers.list@9.0` / `@9.1` shipped: v8.0's plus `apiKey`,
 * which landed while 9.x was still the unreleased head. Same hand-written
 * discipline and same reason as `providerIdSchemaV91` above.
 */
export const providerProfileSchemaV91 = lazySchema(() =>
  z.object({
    ...providerProfileShapeV70,
    enabled: z.boolean().default(true).catch(true),
    apiKey: providerProfileApiKeyStateSchema.nullable().catch(null).optional(),
    launchCommand: z
      .object({
        command: z.string(),
        shell: z.enum(["posix", "powershell"]),
      })
      .nullable()
      .catch(null)
      .optional(),
  }),
);
export type ProviderProfileV91 = z.infer<typeof providerProfileSchemaV91>;

// ── Frozen leaves shared by every RELEASED providers.list line ─────────────
//
// Pin these leaves separately so new enum members cannot widen released
// rows. `frozen-catalog-lines.test.ts` checks their serialized shapes.
// `frozen-lines-reach-no-unreviewed-live-enum.test.ts` tracks remaining
// live enums by field path.

/**
 * Keep the advisory independent. Spreading a live shape inherits new keys.
 */
export const providerAdvisorySchemaV70 = lazySchema(() =>
  z.object({
    kind: z.enum([
      "stale-channel",
      "cannot-confirm-eligibility",
      "yank-keep-running",
      "yank-rollback",
      "row-incompatibility",
    ]),
    detail: z.string().nullable(),
  }),
);
export type ProviderAdvisoryV70 = z.infer<typeof providerAdvisorySchemaV70>;

/**
 * List the arms by hand because `.extend()` cannot pin a discriminated
 * union. Reuse the preimage's frozen reason enum. See
 * `providerManagedInstallStateSchema` for field semantics.
 */
export const providerManagedInstallStateSchemaV70 = lazySchema(() =>
  z.discriminatedUnion("status", [
    z.object({ status: z.literal("absent") }),
    z.object({
      status: z.literal("downloading"),
      percent: z.number().min(0).max(100).nullable(),
      version: z.string().nullable().catch(null).optional(),
    }),
    z.object({
      status: z.literal("installed"),
      version: z.string().nullable().catch(null).optional(),
    }),
    z.object({
      status: z.literal("error"),
      reason: providerManagedInstallErrorReasonSchemaV70,
      version: z.string().nullable().catch(null).optional(),
      message: z.string(),
      retryAtMs: z.number().int().nonnegative().nullable(),
    }),
  ]),
);
export type ProviderManagedInstallStateV70 = z.infer<
  typeof providerManagedInstallStateSchemaV70
>;

/**
 * Pin `autoJudge` with the 9.1 contract that introduced it. Earlier
 * lines omit it.
 */
const autoJudgeKindSchemaV91 = lazySchema(() =>
  z.enum(["provider", "traycer"]),
);

/**
 * 9.0 and 9.1 retain v8's keys. Pin IDs in `sharedWithProviders`
 * separately because overriding the row's `providerId` cannot reach them.
 */
const providerManagedVersionsSchemaV91 = lazySchema(() =>
  z.object({
    autoDownload: z.boolean(),
    pinnedVersion: z.string().nullable(),
    updateAvailable: z.object({ version: z.string() }).nullable(),
    sharedWithProviders: z.array(providerIdSchemaV91).catch([]),
    totalSizeBytes: z.number().int().nonnegative().nullable(),
    available: z.array(providerPackVersionSchema),
  }),
);

/**
 * Keep 9.1's four-key login capability. A top-level `.omit()` cannot
 * block new nested keys such as 9.2's login markers. Freeze each growing
 * leaf here before extending the live shape, including both ID enums.
 *
 * Check how much each catch discards. One unknown `supportedTabs` member
 * resets all native capabilities, including MCP, Plugins and Skills.
 * One unknown sharing ID clears the sharing labels. Pin the enums and
 * use {@link projectOntoFrozenLine} before parsing to drop unknown array
 * members while preserving siblings. Pinning alone moves the loss from
 * the client's decoder to the host's downgrade.
 *
 * A live alias and an identical snapshot serialize alike. Keep both the
 * catalog snapshots and the live-enum reachability test above. When a
 * leaf grows, pin it here instead of regenerating the fixture.
 */
export const providerCliStateSchemaV91 = lazySchema(() =>
  providerCliStateSchemaBeforeNativeSubagents
    .omit({ macosRequirement: true })
    .extend({
      providerId: providerIdSchemaV91,
      profiles: z.array(providerProfileSchemaV91).catch([]),
      managedVersions: providerManagedVersionsSchemaV91
        .nullable()
        .catch(null)
        .optional(),
      loginCapability: providerLoginCapabilitySchemaV70.nullable().catch(null),
      managedInstallState: providerManagedInstallStateSchemaV70
        .nullable()
        .catch(null)
        .optional(),
      advisory: providerAdvisorySchemaV70.nullable().catch(null).optional(),
      autoJudge: autoJudgeKindSchemaV91.optional(),
      nativeCapabilities: providerNativeCapabilitiesSchemaV70.catch(
        DEFAULT_PROVIDER_NATIVE_CAPABILITIES,
      ),
    }),
);
export type ProviderCliStateV91 = z.infer<typeof providerCliStateSchemaV91>;

export const providersListResponseSchemaV91 = lazySchema(() =>
  z.object({
    providers: z.array(providerCliStateSchemaV91),
    native: nativeListResultSchemaBeforeMcpRemedies.nullable().default(null),
  }),
);
export type ProvidersListResponseV91 = z.infer<
  typeof providersListResponseSchemaV91
>;

/**
 * 9.0 shares 9.1's four-key login capability but predates `autoJudge`.
 */
export const providerCliStateSchemaV90 = lazySchema(() =>
  providerCliStateSchemaV91.omit({
    autoJudge: true,
  }),
);
export type ProviderCliStateV90 = z.infer<typeof providerCliStateSchemaV90>;

/**
 * 9.2 inherits 9.1's pins, including both 21-id enums. Newer ids require
 * major 10. Only the login capability differs. It references the live
 * schema to include `remoteSafe` and `selfOpensBrowser`. If that schema
 * grows, freeze its 9.2 shape here and keep the `frozen-catalog-lines`
 * fixture unchanged.
 */
export const providerCliStateSchemaV92 = lazySchema(() =>
  providerCliStateSchemaV91.extend({
    loginCapability: providerLoginCapabilitySchema.nullable().catch(null),
  }),
);
export type ProviderCliStateV92 = z.infer<typeof providerCliStateSchemaV92>;

export const providersListResponseSchemaV92 = lazySchema(() =>
  z.object({
    providers: z.array(providerCliStateSchemaV92),
    native: nativeListResultSchemaBeforeMcpRemedies.nullable().default(null),
  }),
);
export type ProvidersListResponseV92 = z.infer<
  typeof providersListResponseSchemaV92
>;

/**
 * `providers.list` binds this request from 7.0 through 10.15. `native`
 * carries MCP, plugin and skill queries. The v6 → v7 upgrade supplies null
 * for callers without a query. Adding keys here changes released wires.
 * `provider-schemas-v70-pins.test.ts` checks equality with the separate
 * `providersListRequestSchemaV70` copy.
 */
export const providersListRequestSchema = lazySchema(() =>
  z.object({
    forceAuthRefresh: z.boolean().optional(),
    native: nativeListQuerySchema.nullable().default(null),
  }),
);
export type ProvidersListRequest = z.infer<typeof providersListRequestSchema>;

/**
 * `providers.list@10.16` request: adds optional per-account targeting on the
 * `native` query arms while leaving `providersListRequestSchema` frozen for
 * `@7.0..@10.15`.
 */
export const providersListRequestSchemaV1016 = lazySchema(() =>
  z.object({
    forceAuthRefresh: z.boolean().optional(),
    native: nativeListQuerySchemaV1016.nullable().default(null),
  }),
);
export type ProvidersListRequestV1016 = z.infer<
  typeof providersListRequestSchemaV1016
>;

/**
 * Hand-pin v1–v6 requests so `native` and later additions stay off the wire.
 */
export const providersListRequestSchemaBeforeV70 = lazySchema(() =>
  z.object({
    forceAuthRefresh: z.boolean().optional(),
  }),
);
export type ProvidersListRequestBeforeV70 = z.infer<
  typeof providersListRequestSchemaBeforeV70
>;

/**
 * Independent copy of the v7 request, which added `native`. Aliasing or
 * extending another request could inherit new keys. The deep snapshot in
 * `frozen-catalog-lines.ts` guards the shared `nativeListQuerySchema` and
 * shared response leaves.
 */
export const providersListRequestSchemaV70 = lazySchema(() =>
  z.object({
    forceAuthRefresh: z.boolean().optional(),
    native: nativeListQuerySchema.nullable().default(null),
  }),
);
export type ProvidersListRequestV70 = z.infer<
  typeof providersListRequestSchemaV70
>;

/**
 * Frozen `providers.list@10.8` response, before credential home projections.
 * Its row is the frozen 10.9 one, so a key added to the live row cannot widen
 * this line.
 */
export const providersListResponseSchemaV108Preimage = lazySchema(() =>
  z.object({
    providers: z.array(providerCliStateSchemaV109),
    native: nativeListResultSchema.nullable().default(null),
    // Legacy flag for hosts that directed credential management to the
    // account. Current hosts omit it and offer their own provider controls.
    // 10.0–10.4 strip this 10.5 key on reparse, so no emission gate is
    // needed. Optional keeps it omittable in output literals.
    credentialsManagedInAccount: z.boolean().optional(),
    // `"personal"` when this host serves its provider configuration from the
    // person's Personal environment; `null` or absent on a host without
    // environments. Another 10.5 KEY, stripped for an older peer the same way;
    // `.optional()` for the same construction-site reason.
    scope: z.literal("personal").nullable().optional(),
    // The profiles that live on this host only, one entry each: "On <host>
    // only, link to use everywhere". On the envelope rather than on the
    // profile row because `providerProfileSchema` is shared by reference with
    // every provider-state response, released lines included, so a row key
    // would widen all of them. Open strings, so no id enum grows here.
    onHostOnly: z
      .array(
        z.object({
          providerId: z.string().min(1),
          profileId: z.string().min(1),
        }),
      )
      .optional(),
  }),
);
/**
 * Frozen `providers.list@10.9` response: the 10.9 envelope and profile
 * projection over the 10.9 row (`providerCliStateSchemaV109`), before 10.10
 * added `hiddenModelProviders` to the row.
 */
export const providersListResponseSchemaV109Preimage = lazySchema(() =>
  providersListResponseSchemaV108Preimage.extend({
    providers: z.array(
      providerCliStateSchemaV109.extend({
        usageReporting: z.boolean().optional(),
        profiles: z.array(providerProfileProjectionSchemaV1010).catch([]),
      }),
    ),
  }),
);

/** Frozen `providers.list@10.10` response, so no 10.11 key reaches this line. */
export const providersListResponseSchemaV1010Preimage = lazySchema(() =>
  providersListResponseSchemaV108Preimage.extend({
    providers: z.array(
      providerCliStateSchemaV1012Preimage.extend({
        usageReporting: z.boolean().optional(),
        profiles: z.array(providerProfileProjectionSchemaV1010).catch([]),
      }),
    ),
  }),
);

/** Frozen `providers.list@10.11` response, before 10.12's `offersSignIns`. */
export const providersListResponseSchemaV1011Preimage = lazySchema(() =>
  providersListResponseSchemaV108Preimage.extend({
    providers: z.array(
      providerCliStateSchemaV1012Preimage.extend({
        // Older hosts omit the key; current hosts report adapter capability.
        usageReporting: z.boolean().optional(),
        profiles: z.array(providerProfileProjectionSchemaV1015).catch([]),
      }),
    ),
    // The ids a person removed, never rows: the only source of "Was removed". An id in no
    // row, no row's aliases and not here is unknown, not removed. Optional as `onHostOnly` is.
    removedProfiles: z
      .array(
        z.object({
          providerId: z.string().min(1),
          profileId: z.string().min(1),
          aliases: z.array(z.string().min(1)),
        }),
      )
      .optional(),
  }),
);

/** Frozen 10.12 envelope and rows, before key-record routing. */
export const providersListResponseSchemaV1012Preimage = lazySchema(() =>
  providersListResponseSchemaV1011Preimage.extend({
    // True only when the answering computer offers sign-ins by itself in a profile-sync
    // environment; absent reads false. Optional, like `onHostOnly`, so no default is inserted.
    offersSignIns: z.boolean().optional(),
  }),
);
/** Frozen 10.13 list before the mirror environment witness. */
export const providersListResponseSchemaV1013Preimage = lazySchema(() =>
  providersListResponseSchemaV1012Preimage.extend({
    providers: z.array(
      providerCliStateSchemaV1015Preimage.extend({
        usageReporting: z.boolean().optional(),
        profiles: z.array(providerProfileProjectionSchemaV1015).catch([]),
      }),
    ),
  }),
);
/** Frozen 10.14 list: carries the list’s mirror environment even if the mirror has no records. */
export const providersListResponseSchemaV1014Preimage = lazySchema(() =>
  providersListResponseSchemaV1013Preimage.extend({
    profileRecordsEnvironmentId: z.string().min(1).optional(),
  }),
);

/**
 * The item of the environment this computer runs that each of its own acts on an
 * account or a provider's MCP server edits, as the computer decides it: a folder
 * signed in to another account names no item, and a server names the item of the
 * entry its provider holds, or whose copy it reads. A computer running Personal
 * refuses those edits, and the app writes them to the service by these keys. An
 * act with no entry is this computer's own.
 */
export const providersListEnvironmentItemsSchema = lazySchema(() =>
  z.object({
    /**
     * Where this computer's acts are now:
     * - `environment`: in `environmentId`. The items below are the ones its
     *   acts there edit; an act they don't name is its own.
     * - `unsettled`: it can't name them yet. Its placement, or that
     *   environment's configuration, is not read yet, or changed as it read.
     * - `none`: in no environment.
     * Each is an answer: a computer that omits the field leaves its acts its
     * own. Only `environment` carries items.
     */
    placement: z.discriminatedUnion("kind", [
      z.object({
        kind: z.literal("environment"),
        environmentId: z.string().min(1),
      }),
      z.object({ kind: z.literal("unsettled") }),
      z.object({ kind: z.literal("none") }),
    ]),
    /**
     * By the id an account's acts name. Its Remove deletes `itemKey`; its rename
     * and colour edit that item only when `renames`.
     */
    profiles: z.array(
      z.object({
        providerId: z.string().min(1),
        profileId: z.string().min(1),
        itemKey: z.string().min(1),
        renames: z.boolean(),
      }),
    ),
    /**
     * By a provider's global MCP server name. Its Remove deletes `itemKey`; its
     * tool toggle edits that item only when `togglesTools`.
     */
    mcpServers: z.array(
      z.object({
        providerId: z.string().min(1),
        name: z.string().min(1),
        itemKey: z.string().min(1),
        togglesTools: z.boolean(),
      }),
    ),
  }),
);
export type ProvidersListEnvironmentItems = z.infer<
  typeof providersListEnvironmentItemsSchema
>;

/**
 * Frozen `providers.list@10.15` response: carries `environmentItems` before
 * 10.16 added `readOnly` to the `skills` native list result and per-account
 * Antigravity native tabs.
 */
export const providersListResponseSchemaV1015Preimage = lazySchema(() =>
  providersListResponseSchemaV1014Preimage.extend({
    environmentItems: providersListEnvironmentItemsSchema.optional(),
  }),
);

/**
 * Frozen `providers.list@10.16` response: carries, on `@10.16` native skills
 * reads, optional `readOnly`, before 10.17 added `antigravityCliPicker` on the
 * row.
 */
export const providersListResponseSchemaV1016Preimage = lazySchema(() =>
  providersListResponseSchemaV1015Preimage.extend({
    native: nativeListResultSchemaV1016.nullable().default(null),
  }),
);

/**
 * Frozen `providers.list@10.17` response: carries `antigravityCliPicker` on the
 * row, before 10.18 added `antigravityCli` on the row and
 * `antigravityAuthMethod` on the profile.
 */
export const providersListResponseSchemaV1017Preimage = lazySchema(() =>
  providersListResponseSchemaV1016Preimage.extend({
    providers: z.array(
      providerCliStateSchemaV1017Preimage.extend({
        usageReporting: z.boolean().optional(),
        profiles: z.array(providerProfileProjectionSchemaV1015).catch([]),
      }),
    ),
  }),
);
/**
 * Frozen 10.18 response before local material revisions were reported.
 */
export const providersListResponseSchemaV1018Preimage = lazySchema(() =>
  providersListResponseSchemaV1017Preimage.extend({
    providers: z.array(
      providerCliStateSchemaV1018Preimage.extend({
        usageReporting: z.boolean().optional(),
        profiles: z.array(providerProfileProjectionSchema).catch([]),
      }),
    ),
  }),
);
/** Only a managed local listing can attest to the revision of the selected folder. */
export const providersListResponseSchemaV1019Preimage = lazySchema(() =>
  providersListResponseSchemaV1018Preimage.extend({
    onHostOnly: z
      .array(
        providersListResponseSchemaV1018Preimage.shape.onHostOnly
          .unwrap()
          .element.extend({
            materialRevision: localVersionSchema.optional(),
          }),
      )
      .optional(),
  }),
);
export const providerLocalSignInStatusSchema = lazySchema(() =>
  z.enum(["signed-in", "signed-out", "unchecked", "disabled"]),
);
export type ProviderLocalSignInStatus = z.infer<
  typeof providerLocalSignInStatusSchema
>;

const providerLocalSignInSchema = lazySchema(() =>
  z.object({
    status: providerLocalSignInStatusSchema,
    // A confirmed signed-out login with no covering profile on this host.
    needsSignIn: z.boolean(),
    // Kept for Settings so the person can turn the login back on.
    disabledProfile: providerProfileProjectionSchema.optional(),
  }),
);
export type ProviderLocalSignIn = z.infer<typeof providerLocalSignInSchema>;

export const providersListRequestSchemaV1020 = lazySchema(() =>
  providersListRequestSchemaV1016.extend({
    expectedEnvironmentId: z.string().min(1).optional(),
  }),
);
export type ProvidersListRequestV1020 = z.infer<
  typeof providersListRequestSchemaV1020
>;

/** A message can ask for the accounts of its own provider while the full list loads. */
export const providersListRequestSchemaV1023 = lazySchema(() =>
  providersListRequestSchemaV1020.extend({
    onlyProvider: providerIdSchema.optional(),
  }),
);
export type ProvidersListRequestV1023 = z.infer<
  typeof providersListRequestSchemaV1023
>;

/** Only a scheduling hint on a scoped read. Never selects an account or requests material. */
export const providersListRequestSchemaV1024 = lazySchema(() =>
  providersListRequestSchemaV1023.extend({
    waitingProfileId: z.string().min(1).optional(),
  }),
);
export type ProvidersListRequestV1024 = z.infer<
  typeof providersListRequestSchemaV1024
>;

/** Frozen 10.20 response before 10.21 added `provenance` on the provider row. */
export const providersListResponseSchemaV1020Preimage = lazySchema(() =>
  providersListResponseSchemaV1019Preimage.extend({
    providers: z.array(
      providersListResponseSchemaV1019Preimage.shape.providers.element.extend({
        localSignIn: providerLocalSignInSchema.optional(),
      }),
    ),
  }),
);

/** Frozen 10.21 response with provider provenance and no skill removal IDs. */
export const providersListResponseSchemaV1021Preimage = lazySchema(() =>
  providersListResponseSchemaV1020Preimage.extend({
    providers: z.array(
      providerCliStateSchemaV1021Preimage.extend({
        usageReporting: z.boolean().optional(),
        profiles: z.array(providerProfileProjectionSchema).catch([]),
        localSignIn: providerLocalSignInSchema.optional(),
      }),
    ),
  }),
);

export const providersListResponseSchemaV1022Preimage = lazySchema(() =>
  providersListResponseSchemaV1021Preimage.extend({
    native: nativeListResultSchemaV1022.nullable().default(null),
  }),
);
// The 10.23 filter changes only the request. Keep the published 10.22 row frozen.
export const providersListResponseSchemaV1023Preimage = lazySchema(() =>
  providersListResponseSchemaV1022Preimage.clone(),
);
export const providersListResponseSchemaV1024Preimage = lazySchema(() =>
  providersListResponseSchemaV1023Preimage.clone(),
);
export const providersListResponseSchema = lazySchema(() =>
  providersListResponseSchemaV1024Preimage.extend({
    native: nativeListResultSchemaV1025.nullable().default(null),
  }),
);
export type ProvidersListResponse = z.infer<typeof providersListResponseSchema>;

/**
 * Hand-pin the 10.7 envelope against new keys. 10.8 added native memory
 * only to the row.
 */
export const providersListResponseSchemaV107Preimage = lazySchema(() =>
  z.object({
    providers: z.array(providerCliStateSchemaV107),
    native: nativeListResultSchema.nullable().default(null),
    credentialsManagedInAccount: z.boolean().optional(),
    scope: z.literal("personal").nullable().optional(),
    onHostOnly: z
      .array(
        z.object({
          providerId: z.string().min(1),
          profileId: z.string().min(1),
        }),
      )
      .optional(),
  }),
);

/**
 * Keep the 10.6 envelope independent. 10.7 added `chatsFollow` to the row.
 */
export const providersListResponseSchemaV106Preimage = lazySchema(() =>
  z.object({
    providers: z.array(providerCliStateSchemaV106),
    native: nativeListResultSchema.nullable().default(null),
    credentialsManagedInAccount: z.boolean().optional(),
    scope: z.literal("personal").nullable().optional(),
    onHostOnly: z
      .array(
        z.object({
          providerId: z.string().min(1),
          profileId: z.string().min(1),
        }),
      )
      .optional(),
  }),
);

/** The list@10.0 response before MCP remedies and notices were introduced. */
export const providersListResponseSchemaV100Preimage = lazySchema(() =>
  z.object({
    providers: z.array(
      providerCliStateSchemaBeforeNativeSubagents
        .omit({ macosRequirement: true })
        .extend({
          nativeCapabilities:
            providerNativeCapabilitiesSchemaBeforeMcpRemedies.catch(
              DEFAULT_PROVIDER_NATIVE_CAPABILITIES,
            ),
        }),
    ),
    native: nativeListResultSchemaBeforeMcpRemedies.nullable().default(null),
  }),
);

/** The released list@10.1 shape before the list-only macOS verdict. */
export const providersListResponseSchemaV101Preimage = lazySchema(() =>
  z.object({
    providers: z.array(
      providerCliStateSchemaBeforeNativeSubagents
        .omit({ macosRequirement: true })
        .extend({
          nativeCapabilities:
            providerNativeCapabilitiesSchemaBeforeOpenChatPlugins.catch(
              DEFAULT_PROVIDER_NATIVE_CAPABILITIES,
            ),
        }),
    ),
    native: nativeListResultSchemaV101Preimage.nullable().default(null),
  }),
);

/** The published list@10.2 shape, before MCP origin and coverage. */
export const providersListResponseSchemaV102Preimage = lazySchema(() =>
  z.object({
    providers: z.array(
      providerCliStateSchemaBeforeNativeSubagents.extend({
        nativeCapabilities:
          providerNativeCapabilitiesSchemaBeforeOpenChatPlugins.catch(
            DEFAULT_PROVIDER_NATIVE_CAPABILITIES,
          ),
      }),
    ),
    native: nativeListResultSchemaV101Preimage.nullable().default(null),
  }),
);

/** Kilo's published list@10.3 before the open-chat plugin capability. */
export const providersListResponseSchemaV103Preimage = lazySchema(() =>
  z.object({
    providers: z.array(
      providerCliStateSchemaBeforeNativeSubagents.extend({
        nativeCapabilities:
          providerNativeCapabilitiesSchemaBeforeOpenChatPlugins.catch(
            DEFAULT_PROVIDER_NATIVE_CAPABILITIES,
          ),
      }),
    ),
    native: nativeListResultSchema.nullable().default(null),
  }),
);

/**
 * Pin the 10.4 envelope independently to exclude 10.5's account flag,
 * `scope`, `onHostOnly` and future keys. The row predates `nativeSubagents`
 * but must share the 10.5 ID enums because minors cannot widen response
 * enums. Freeze growing rows instead of updating `frozen-catalog-lines`.
 */
export const providersListResponseSchemaV104Preimage = lazySchema(() =>
  z.object({
    providers: z.array(providerCliStateSchemaBeforeNativeSubagents),
    native: nativeListResultSchema.nullable().default(null),
  }),
);

/**
 * Pin the 10.5 envelope independently. Its row predates 10.6's `managedLines`
 * and bundled selection `line`.
 */
export const providersListResponseSchemaV105Preimage = lazySchema(() =>
  z.object({
    providers: z.array(providerCliStateSchemaV105),
    native: nativeListResultSchema.nullable().default(null),
    credentialsManagedInAccount: z.boolean().optional(),
    scope: z.literal("personal").nullable().optional(),
    onHostOnly: z
      .array(
        z.object({
          providerId: z.string().min(1),
          profileId: z.string().min(1),
        }),
      )
      .optional(),
  }),
);

/**
 * Frozen `providers.list@9.0` response - the pre-`autoJudge` provider state.
 *
 * A 9.0 peer needs no bridge to reach it: `autoJudge` is a new KEY, and a
 * within-major re-parse through this shape strips an unknown key rather than
 * rejecting it (unlike a new ENUM MEMBER, which is what forced
 * `responseGrowthProjectionGated` on `agent.gui.listHarnesses@9.1`). The
 * cross-major bridges get it free for the same reason: every one of them
 * re-parses through a frozen `providerCliStateSchemaV*`.
 */
export const providersListResponseSchemaV90 = lazySchema(() =>
  z.object({
    providers: z.array(providerCliStateSchemaV90),
    native: nativeListResultSchemaBeforeMcpRemedies.nullable().default(null),
  }),
);
export type ProvidersListResponseV90 = z.infer<
  typeof providersListResponseSchemaV90
>;

// ── Frozen protocol-v2.0 provider state + list response (before Amp) ───────
// Filter Amp from v3 lists for v2 and v1 callers. Mutation @2.0 echoes can
// include Amp, so keep this ID enum specific to list@2.0. Pin the base to
// exclude `profiles`, `nativeCapabilities` and later fields.
export const providerCliStateSchemaV20 = lazySchema(() =>
  z.object({
    providerId: providerIdSchemaV20,
    ...providerCliStateBaseShapeV20,
    auth: PROVIDER_AUTH_SCHEMA_V20,
  }),
);
export type ProviderCliStateV20 = z.infer<typeof providerCliStateSchemaV20>;
export const providersListResponseSchemaV20 = lazySchema(() =>
  z.object({
    providers: z.array(providerCliStateSchemaV20),
  }),
);
export type ProvidersListResponseV20 = z.infer<
  typeof providersListResponseSchemaV20
>;

/**
 * Tag-exact host-v1.1.5 shape for state-returning mutation @2.0 responses.
 * Amp-inclusive (the released @2.0 mutation surface accepted amp); no
 * `nativeCapabilities` (@2.1-only). Distinct from list@2.0's pre-amp freeze.
 * Oracle: `git show host-v1.1.5:protocol/src/host/provider-schemas.ts` —
 * mutation responses reused the then-latest amp-inclusive state schema.
 */
export const providerMutationCliStateSchemaV20 = lazySchema(() =>
  z.object({
    providerId: providerIdSchema,
    ...providerCliStateBaseShapeV20,
    auth: PROVIDER_AUTH_SCHEMA_V20,
  }),
);
export type ProviderMutationCliStateV20 = z.infer<
  typeof providerMutationCliStateSchemaV20
>;

// ── Frozen protocol-v3.0 provider state + list response (with Amp, before ──
// Devin/Pi). `providers.list` always returns every provider; v3.0 shipped with
// Amp but no profiles. The v3 → v4 upgrade fills `profiles: []`. Filter
// Devin and Pi on downgrade to v3 or earlier. Keep this base independent
// of live fields so non-strict parsing strips `profiles` and their emails
// and labels from v3 responses.
const providerCliStateBaseShapeV30 = {
  enabled: lazySchema(() => z.boolean()),
  disabledBy: lazySchema(() => providerDisabledBySchema.nullable()),
  selected: providerSelectionSchemaV10,
  candidates: lazySchema(() => z.array(providerCliCandidateSchema)),
  authPending: lazySchema(() => z.boolean()),
  checkedAt: lazySchema(() => z.number().nullable()),
  apiKey: providerApiKeyStateSchema,
  terminalAgentArgs: lazySchema(() => z.string().catch("")),
  envOverrides: lazySchema(() => z.array(providerEnvOverrideSchema).catch([])),
  loginCapability: lazySchema(() =>
    providerLoginCapabilitySchemaV10.nullable().catch(null),
  ),
  availabilityPending: lazySchema(() => z.boolean().catch(false)),
};

export const providerCliStateSchemaV30 = lazySchema(() =>
  z.object({
    providerId: providerIdSchemaV30,
    ...providerCliStateBaseShapeV30,
    auth: PROVIDER_AUTH_SCHEMA_V20,
  }),
);
export type ProviderCliStateV30 = z.infer<typeof providerCliStateSchemaV30>;
export const providersListResponseSchemaV30 = lazySchema(() =>
  z.object({
    providers: z.array(providerCliStateSchemaV30),
  }),
);
export type ProvidersListResponseV30 = z.infer<
  typeof providersListResponseSchemaV30
>;

// ── Frozen protocol-v4.0 provider state + list response (with Devin/Pi, ────
// before Hermes/omp). `providers.list` always returns every provider; v4.0
// includes Devin, Pi, profiles and code paste. Downgrade bridges filter
// Hermes (v5) and omp (v6) for v4 and earlier. Freeze the login capability
// as well as the keys so nested fields cannot widen v4–v6 lists or @2.1
// mutation echoes.
const providerCliStateBaseShapeV40 = {
  enabled: lazySchema(() => z.boolean()),
  disabledBy: lazySchema(() => providerDisabledBySchema.nullable()),
  selected: providerSelectionSchemaV10,
  candidates: lazySchema(() => z.array(providerCliCandidateSchema)),
  authPending: lazySchema(() => z.boolean()),
  checkedAt: lazySchema(() => z.number().nullable()),
  apiKey: providerApiKeyStateSchema,
  terminalAgentArgs: lazySchema(() => z.string().catch("")),
  envOverrides: lazySchema(() => z.array(providerEnvOverrideSchema).catch([])),
  loginCapability: lazySchema(() =>
    providerLoginCapabilitySchemaV40.nullable().catch(null),
  ),
  availabilityPending: lazySchema(() => z.boolean().catch(false)),
  profiles: lazySchema(() => z.array(providerProfileSchemaV70).catch([])),
};

export const providerCliStateSchemaV40 = lazySchema(() =>
  z.object({
    providerId: providerIdSchemaV40,
    ...providerCliStateBaseShapeV40,
    auth: PROVIDER_AUTH_SCHEMA_V20,
  }),
);
export type ProviderCliStateV40 = z.infer<typeof providerCliStateSchemaV40>;
export const providersListResponseSchemaV40 = lazySchema(() =>
  z.object({
    providers: z.array(providerCliStateSchemaV40),
  }),
);

/**
 * v5 adds Hermes to v4's IDs. Reuse the frozen v4 base because spreading
 * the live base would also add v7's pack registry fields.
 */
export const providerCliStateSchemaV50 = lazySchema(() =>
  z.object({
    providerId: providerIdSchemaV50,
    ...providerCliStateBaseShapeV40,
    auth: PROVIDER_AUTH_SCHEMA_V20,
  }),
);
export type ProviderCliStateV50 = z.infer<typeof providerCliStateSchemaV50>;

export const providersListResponseSchemaV50 = lazySchema(() =>
  z.object({
    providers: z.array(providerCliStateSchemaV50),
  }),
);

/**
 * v6 adds omp to v5's IDs. The frozen v4 base ensures that reparsing on
 * the v7 → v6 downgrade strips the pack registry fields.
 */
export const providerCliStateSchemaV60 = lazySchema(() =>
  z.object({
    providerId: providerIdSchemaV60,
    ...providerCliStateBaseShapeV40,
    auth: PROVIDER_AUTH_SCHEMA_V20,
  }),
);
export type ProviderCliStateV60 = z.infer<typeof providerCliStateSchemaV60>;

export const providersListResponseSchemaV60 = lazySchema(() =>
  z.object({
    providers: z.array(providerCliStateSchemaV60),
  }),
);
export type ProvidersListResponseV60 = z.infer<
  typeof providersListResponseSchemaV60
>;
export type ProvidersListResponseV40 = z.infer<
  typeof providersListResponseSchemaV40
>;

// ── Historical v7.0 pre-image ─────────────────────────────────────────────
// This shape backs no wire contract. The v6 -> v7 upgrade uses it as a first
// normalization pass before filling the version-manager fields that shipped in
// v7.0. Its hand-copied key set and deep compatibility snapshot keep that
// historical upgrade stable while the live v8.0 shape grows.
const providerCliStateBaseShapeV70Preimage = {
  enabled: lazySchema(() => z.boolean()),
  disabledBy: lazySchema(() => providerDisabledBySchema.nullable()),
  selected: providerSelectionSchemaV10,
  candidates: lazySchema(() => z.array(providerCliCandidateSchema)),
  authPending: lazySchema(() => z.boolean()),
  checkedAt: lazySchema(() => z.number().nullable()),
  apiKey: providerApiKeyStateSchema,
  terminalAgentArgs: lazySchema(() => z.string().catch("")),
  envOverrides: lazySchema(() => z.array(providerEnvOverrideSchema).catch([])),
  loginCapability: lazySchema(() =>
    providerLoginCapabilitySchemaV70.nullable().catch(null),
  ),
  availabilityPending: lazySchema(() => z.boolean().catch(false)),
  profiles: lazySchema(() => z.array(providerProfileSchemaV70).catch([])),
  // Keep omission valid in host literals and distinct from malformed
  // values, which fall back to null.
  managedInstallState: lazySchema(() =>
    providerManagedInstallStateSchemaV70Preimage
      .nullable()
      .catch(null)
      .optional(),
  ),
  versionVisibility: lazySchema(() =>
    providerVersionVisibilitySchema.nullable().catch(null).optional(),
  ),
  advisory: lazySchema(() =>
    providerAdvisorySchema.nullable().catch(null).optional(),
  ),
  cliBinaryResolved: lazySchema(() => z.boolean().catch(true).optional()),
};

export const providerCliStateSchemaV70Preimage = lazySchema(() =>
  z.object({
    providerId: providerIdSchemaV70,
    ...providerCliStateBaseShapeV70Preimage,
    auth: PROVIDER_AUTH_SCHEMA_V20,
    // Preserve the preimage fallback and descriptor, including the tab
    // list before `modelProviders`.
    nativeCapabilities: providerNativeCapabilitiesSchemaV70Preimage.catch(
      DEFAULT_PROVIDER_NATIVE_CAPABILITIES_V70_PREIMAGE,
    ),
  }),
);
export type ProviderCliStateV70Preimage = z.infer<
  typeof providerCliStateSchemaV70Preimage
>;

export const providersListResponseSchemaV70Preimage = lazySchema(() =>
  z.object({
    providers: z.array(providerCliStateSchemaV70Preimage),
    native: nativeListResultSchemaV70Preimage.nullable().default(null),
  }),
);
export type ProvidersListResponseV70Preimage = z.infer<
  typeof providersListResponseSchemaV70Preimage
>;

// ── Frozen protocol-v7.0 provider state + list response ────────────────────
//
// Keep v7.0's wire shape (including version management) separate from the
// preimage used for the first v6 → v7 upgrade pass and compatibility checks.
//
// Why publish new fields on a new version rather
// than widening v7.0 in place: `registry.ts`'s head-line note licenses an
// unreleased line to grow, but even release candidates excluded from the
// support floor speak v7.0. Negotiation cannot distinguish two shapes at
// the same version, and strict peers may reject the response.
//
// Freeze growing leaves here, including profiles before v8 eligibility and
// login capabilities before 9.2. See `providerCliStateSchemaV91` for why
// nested arrays also require projection before parsing. Preserve the deep
// `frozen-catalog-lines` snapshot. The live-enum reachability test catches
// identically serialized aliases the snapshot cannot detect.
const providerCliStateBaseShapeV70 = {
  enabled: lazySchema(() => z.boolean()),
  disabledBy: lazySchema(() => providerDisabledBySchema.nullable()),
  selected: providerSelectionSchemaV10,
  candidates: lazySchema(() => z.array(providerCliCandidateSchema)),
  authPending: lazySchema(() => z.boolean()),
  checkedAt: lazySchema(() => z.number().nullable()),
  apiKey: providerApiKeyStateSchema,
  terminalAgentArgs: lazySchema(() => z.string().catch("")),
  envOverrides: lazySchema(() => z.array(providerEnvOverrideSchema).catch([])),
  // Share the preimage's four-key capability to exclude 9.2 login markers.
  loginCapability: lazySchema(() =>
    providerLoginCapabilitySchemaV70.nullable().catch(null),
  ),
  availabilityPending: lazySchema(() => z.boolean().catch(false)),
  profiles: lazySchema(() => z.array(providerProfileSchemaV70).catch([])),
  // Preserve omission separately from malformed values caught as null.
  managedInstallState: lazySchema(() =>
    providerManagedInstallStateSchemaV70.nullable().catch(null).optional(),
  ),
  versionVisibility: lazySchema(() =>
    providerVersionVisibilitySchema.nullable().catch(null).optional(),
  ),
  advisory: lazySchema(() =>
    providerAdvisorySchemaV70.nullable().catch(null).optional(),
  ),
  cliBinaryResolved: lazySchema(() => z.boolean().catch(true).optional()),
  packId: lazySchema(() => z.string().nullable().catch(null).optional()),
  // Pin nested `sharedWithProviders` IDs to the same v7 set as the row.
  managedVersions: lazySchema(() =>
    providerManagedVersionsSchemaV70.nullable().catch(null).optional(),
  ),
  managedVersionsUnavailable: lazySchema(() =>
    providerManagedVersionsUnavailableSchema.nullable().catch(null).optional(),
  ),
  nextRunBinary: lazySchema(() =>
    providerNextRunBinarySchema.nullable().catch(null).optional(),
  ),
};

export const providerCliStateSchemaV70 = lazySchema(() =>
  z.object({
    providerId: providerIdSchemaV70,
    ...providerCliStateBaseShapeV70,
    auth: PROVIDER_AUTH_SCHEMA_V20,
    nativeCapabilities: providerNativeCapabilitiesSchemaV70.catch(
      DEFAULT_PROVIDER_NATIVE_CAPABILITIES,
    ),
  }),
);
export type ProviderCliStateV70 = z.infer<typeof providerCliStateSchemaV70>;

export const providersListResponseSchemaV70 = lazySchema(() =>
  z.object({
    providers: z.array(providerCliStateSchemaV70),
    native: nativeListResultSchemaBeforeMcpRemedies.nullable().default(null),
  }),
);
export type ProvidersListResponseV70 = z.infer<
  typeof providersListResponseSchemaV70
>;

// ── Frozen protocol-v8.0 provider state + list response ────────────────────
//
// Keep v8's keys independent of the live shape. Exclude Antigravity from
// both row and sharing IDs, and `apiKey` from profiles.
const providerManagedVersionsSchemaV80 = lazySchema(() =>
  z.object({
    autoDownload: z.boolean(),
    pinnedVersion: z.string().nullable(),
    updateAvailable: z.object({ version: z.string() }).nullable(),
    // Sharing IDs are also sent to clients and need the v8 enum.
    sharedWithProviders: z.array(providerIdSchemaV80).catch([]),
    totalSizeBytes: z.number().int().nonnegative().nullable(),
    available: z.array(providerPackVersionSchema),
  }),
);

/**
 * v8 shipped `launchCommand` but predates profile `apiKey`. Even an
 * optional addition would break the frozen contract. A v8 host omits
 * the key, so consumers would see `undefined`.
 */
export const providerProfileSchemaV80 = lazySchema(() =>
  z.object({
    ...providerProfileShapeV70,
    enabled: z.boolean().default(true).catch(true),
    launchCommand: z
      .object({
        command: z.string(),
        shell: z.enum(["posix", "powershell"]),
      })
      .nullable()
      .catch(null)
      .optional(),
  }),
);
export type ProviderProfileV80 = z.infer<typeof providerProfileSchemaV80>;

const providerCliStateBaseShapeV80 = {
  enabled: lazySchema(() => z.boolean()),
  disabledBy: lazySchema(() => providerDisabledBySchema.nullable()),
  selected: providerSelectionSchemaV10,
  candidates: lazySchema(() => z.array(providerCliCandidateSchema)),
  authPending: lazySchema(() => z.boolean()),
  checkedAt: lazySchema(() => z.number().nullable()),
  apiKey: providerApiKeyStateSchema,
  terminalAgentArgs: lazySchema(() => z.string().catch("")),
  envOverrides: lazySchema(() => z.array(providerEnvOverrideSchema).catch([])),
  // v8 shares v7's four login fields and predates `remoteSafe`.
  loginCapability: lazySchema(() =>
    providerLoginCapabilitySchemaV70.nullable().catch(null),
  ),
  availabilityPending: lazySchema(() => z.boolean().catch(false)),
  profiles: lazySchema(() => z.array(providerProfileSchemaV80).catch([])),
  managedInstallState: lazySchema(() =>
    providerManagedInstallStateSchemaV70.nullable().catch(null).optional(),
  ),
  versionVisibility: lazySchema(() =>
    providerVersionVisibilitySchema.nullable().catch(null).optional(),
  ),
  advisory: lazySchema(() =>
    providerAdvisorySchemaV70.nullable().catch(null).optional(),
  ),
  cliBinaryResolved: lazySchema(() => z.boolean().catch(true).optional()),
  packId: lazySchema(() => z.string().nullable().catch(null).optional()),
  managedVersions: lazySchema(() =>
    providerManagedVersionsSchemaV80.nullable().catch(null).optional(),
  ),
  managedVersionsUnavailable: lazySchema(() =>
    providerManagedVersionsUnavailableSchema.nullable().catch(null).optional(),
  ),
  nextRunBinary: lazySchema(() =>
    providerNextRunBinarySchema.nullable().catch(null).optional(),
  ),
};

export const providerCliStateSchemaV80 = lazySchema(() =>
  z.object({
    providerId: providerIdSchemaV80,
    ...providerCliStateBaseShapeV80,
    auth: PROVIDER_AUTH_SCHEMA_V20,
    nativeCapabilities: providerNativeCapabilitiesSchemaV70.catch(
      DEFAULT_PROVIDER_NATIVE_CAPABILITIES,
    ),
  }),
);
export type ProviderCliStateV80 = z.infer<typeof providerCliStateSchemaV80>;

export const providersListResponseSchemaV80 = lazySchema(() =>
  z.object({
    providers: z.array(providerCliStateSchemaV80),
    native: nativeListResultSchemaBeforeMcpRemedies.nullable().default(null),
  }),
);
export type ProvidersListResponseV80 = z.infer<
  typeof providersListResponseSchemaV80
>;

// `providers.list` upgrades directly from 7.0 to 8.0 (Reasonix and profile
// eligibility). Sticky boolean enablement leaves no separate 7.1 shape.
// `agent.gui.listHarnesses@7.1` does add `authStatus` so the picker can
// dim enabled providers whose accounts are signed out.

// Frozen protocol-v1.0 provider state + list response. The v2.0 line of
// `providers.list` adds ACP GUI harness providers; the v2→v1 bridge filters
// them for v1.0 callers.
export const providerCliStateSchemaV10 = lazySchema(() =>
  z.strictObject({
    providerId: providerIdSchemaV10,
    ...providerCliStateBaseShapeV10,
    auth: PROVIDER_AUTH_SCHEMA_V10,
  }),
);
export type ProviderCliStateV10 = z.infer<typeof providerCliStateSchemaV10>;
export const providersListResponseSchemaV10 = lazySchema(() =>
  z.object({
    providers: z.array(providerCliStateSchemaV10),
  }),
);
export type ProvidersListResponseV10 = z.infer<
  typeof providersListResponseSchemaV10
>;

export {
  DEFAULT_PROVIDER_NATIVE_CAPABILITIES,
  DEFAULT_PROVIDER_NATIVE_CAPABILITIES_V70_PREIMAGE,
  providerNativeCapabilitiesSchemaV70Preimage,
  type ProviderNativeCapabilities,
  type ProviderNativeCapabilitiesV70Preimage,
};

// ── Frozen major-2.1 mutation-response provider state (pre-registry) ───────
// @2.1 adds profiles and code paste to the @2.0 echo, matching the frozen
// v4 list base. Keep registry state on `providers.list` since login and
// settings changes do not report installation state. Both mutation echoes
// can use the live ID enum because they return the caller's requested ID
// (see `providers.set*` and `providers.add*` in compat-exceptions.json).
export const providerMutationCliStateSchemaV21 = lazySchema(() =>
  z.object({
    providerId: providerIdSchema,
    ...providerCliStateBaseShapeV40,
    auth: PROVIDER_AUTH_SCHEMA_V20,
  }),
);
export type ProviderMutationCliStateV21 = z.infer<
  typeof providerMutationCliStateSchemaV21
>;

/** Live request: `providers.setSelection@2.2`, whose bundled arm carries `line`. */
export const providersSetSelectionRequestSchema = lazySchema(() =>
  z.object({
    providerId: providerIdSchema,
    selection: providerSelectionSchema,
  }),
);
/**
 * Frozen `providers.setSelection@2.0` / `@2.1` request: the selection before
 * `line`. A 2.2 caller re-parsed through it loses `line`, which a host on those
 * lines could not act on anyway.
 */
export const providersSetSelectionRequestSchemaV21 = lazySchema(() =>
  z.object({
    providerId: providerIdSchema,
    selection: providerSelectionSchemaV10,
  }),
);
export const providersSetSelectionRequestSchemaV10 = lazySchema(() =>
  z.strictObject({
    providerId: providerIdSchemaV10,
    selection: providerSelectionSchemaV10,
  }),
);
export type ProvidersSetSelectionRequest = z.infer<
  typeof providersSetSelectionRequestSchema
>;

/**
 * Live response: `providers.setSelection@2.2` echoes the selection it just
 * stored, `line` included, so a caller reading the echo sees the Managed row it
 * chose rather than a plain `bundled` (which reads as Managed 2.x).
 */
export const providersSetSelectionResponseSchema = lazySchema(() =>
  z.object({
    state: providerMutationCliStateSchemaV21.extend({
      selected: providerSelectionSchema,
    }),
  }),
);
/** Frozen `providers.setSelection@2.1` response: the selection before `line`. */
export const providersSetSelectionResponseSchemaV21 = lazySchema(() =>
  z.object({
    state: providerMutationCliStateSchemaV21,
  }),
);
export const providersSetSelectionResponseSchemaV20 = lazySchema(() =>
  z.object({
    state: providerMutationCliStateSchemaV20,
  }),
);
export const providersSetSelectionResponseSchemaV10 = lazySchema(() =>
  z.object({
    state: providerCliStateSchemaV10,
  }),
);
export type ProvidersSetSelectionResponse = z.infer<
  typeof providersSetSelectionResponseSchema
>;

export const providersAddCustomPathRequestSchema = lazySchema(() =>
  z.object({
    providerId: providerIdSchema,
    path: z.string().min(1),
  }),
);
export const providersAddCustomPathRequestSchemaV10 = lazySchema(() =>
  z.strictObject({
    providerId: providerIdSchemaV10,
    path: z.string().min(1),
  }),
);
export type ProvidersAddCustomPathRequest = z.infer<
  typeof providersAddCustomPathRequestSchema
>;

export const providersAddCustomPathResponseSchema = lazySchema(() =>
  z.object({
    state: providerMutationCliStateSchemaV21,
  }),
);
export const providersAddCustomPathResponseSchemaV20 = lazySchema(() =>
  z.object({
    state: providerMutationCliStateSchemaV20,
  }),
);
export const providersAddCustomPathResponseSchemaV10 = lazySchema(() =>
  z.object({
    state: providerCliStateSchemaV10,
  }),
);
export type ProvidersAddCustomPathResponse = z.infer<
  typeof providersAddCustomPathResponseSchema
>;

export const providersRemoveCustomPathRequestSchema = lazySchema(() =>
  z.object({
    providerId: providerIdSchema,
    path: z.string().min(1),
  }),
);
export const providersRemoveCustomPathRequestSchemaV10 = lazySchema(() =>
  z.strictObject({
    providerId: providerIdSchemaV10,
    path: z.string().min(1),
  }),
);
export type ProvidersRemoveCustomPathRequest = z.infer<
  typeof providersRemoveCustomPathRequestSchema
>;

export const providersRemoveCustomPathResponseSchema = lazySchema(() =>
  z.object({
    state: providerMutationCliStateSchemaV21,
  }),
);
export const providersRemoveCustomPathResponseSchemaV20 = lazySchema(() =>
  z.object({
    state: providerMutationCliStateSchemaV20,
  }),
);
export const providersRemoveCustomPathResponseSchemaV10 = lazySchema(() =>
  z.object({
    state: providerCliStateSchemaV10,
  }),
);
export type ProvidersRemoveCustomPathResponse = z.infer<
  typeof providersRemoveCustomPathResponseSchema
>;

/**
 * Frozen `providers.setEnabled@2.0` request (classic enable/disable only).
 */
export const providersSetEnabledRequestSchemaV20 = lazySchema(() =>
  z.object({
    providerId: providerIdSchema,
    enabled: z.boolean(),
  }),
);
export type ProvidersSetEnabledRequestV20 = z.infer<
  typeof providersSetEnabledRequestSchemaV20
>;

/**
 * Released @2.1 peers require an explicit `enabled` boolean. Send native
 * mutations through the optional `providers.nativeMutate` method.
 */
export const providersSetEnabledRequestSchema = lazySchema(() =>
  z.object({
    providerId: providerIdSchema,
    enabled: z.boolean(),
  }),
);
export const providersSetEnabledRequestSchemaV10 = lazySchema(() =>
  z.strictObject({
    providerId: providerIdSchemaV10,
    enabled: z.boolean(),
  }),
);
export type ProvidersSetEnabledRequest = z.infer<
  typeof providersSetEnabledRequestSchema
>;

/**
 * Keep the @2.1 state echo frozen. `providers.nativeMutate` returns its
 * own results.
 */
export const providersSetEnabledResponseSchema = lazySchema(() =>
  z.object({
    state: providerMutationCliStateSchemaV21,
  }),
);
export const providersSetEnabledResponseSchemaV20 = lazySchema(() =>
  z.object({
    state: providerMutationCliStateSchemaV20,
  }),
);
export const providersSetEnabledResponseSchemaV10 = lazySchema(() =>
  z.object({
    state: providerCliStateSchemaV10,
  }),
);
export type ProvidersSetEnabledResponse = z.infer<
  typeof providersSetEnabledResponseSchema
>;

/**
 * @2.1 folds profile actions into `setEnabled` for handshake compatibility.
 * Missing or null `profileAction` means a plain toggle. The echo reflects
 * profile changes in `state.profiles`. The @2.0 → @2.1 upgrade fills `[]`.
 */
export const providersSetEnabledRequestSchemaV21 = lazySchema(() =>
  providersSetEnabledRequestSchema.extend({
    profileAction: providerProfileActionSchema.nullable().default(null),
  }),
);
export type ProvidersSetEnabledRequestV21 = z.infer<
  typeof providersSetEnabledRequestSchemaV21
>;

export const providersSetEnabledRequestSchemaV22 = lazySchema(() =>
  providersSetEnabledRequestSchema.extend({
    profileAction: providerProfileActionSchemaV22.nullable().default(null),
  }),
);
export type ProvidersSetEnabledRequestV22 = z.infer<
  typeof providersSetEnabledRequestSchemaV22
>;

/** Only a local rename or remove can carry a binding guard. */
export const providersSetEnabledRequestSchemaV23 = lazySchema(() =>
  providersSetEnabledRequestSchemaV22
    .extend(localWriteGuardSchema.shape)
    .refine(completeLocalGuard),
);
export type ProvidersSetEnabledRequestV23 = z.infer<
  typeof providersSetEnabledRequestSchemaV23
>;

// `setEnabled@2.2` still requires a boolean even for a profile action.
// There is no tri-state `mode`.

export const providersSetApiKeyRequestSchema = lazySchema(() =>
  z.object({
    providerId: providerIdSchema,
    apiKey: z.string().min(1),
  }),
);
export const providersSetApiKeyRequestSchemaV10 = lazySchema(() =>
  z.strictObject({
    providerId: providerIdSchemaV10,
    apiKey: z.string().min(1),
  }),
);
export type ProvidersSetApiKeyRequest = z.infer<
  typeof providersSetApiKeyRequestSchema
>;

export const providersSetApiKeyResponseSchema = lazySchema(() =>
  z.object({
    state: providerMutationCliStateSchemaV21,
  }),
);
export const providersSetApiKeyResponseSchemaV20 = lazySchema(() =>
  z.object({
    state: providerMutationCliStateSchemaV20,
  }),
);
export const providersSetApiKeyResponseSchemaV10 = lazySchema(() =>
  z.object({
    state: providerCliStateSchemaV10,
  }),
);
export type ProvidersSetApiKeyResponse = z.infer<
  typeof providersSetApiKeyResponseSchema
>;

/** Captures the computer's joining and local choice before the client changes the record. */
export const providersBeginApiKeyChangeRequestSchema = lazySchema(() =>
  z.strictObject({ providerId: providerIdSchema }),
);
export type ProvidersBeginApiKeyChangeRequest = z.infer<
  typeof providersBeginApiKeyChangeRequestSchema
>;

/** The token is opaque and single-use; the legacy path has no record change to settle. */
export const providersBeginApiKeyChangeResponseSchema = lazySchema(() =>
  z.discriminatedUnion("mode", [
    z.strictObject({
      mode: z.literal("legacy"),
      changeToken: z.null(),
      environmentId: z.null(),
    }),
    z.strictObject({
      mode: z.literal("record"),
      changeToken: z.string().min(1),
      environmentId: z.string().min(1),
    }),
  ]),
);
export type ProvidersBeginApiKeyChangeResponse = z.infer<
  typeof providersBeginApiKeyChangeResponseSchema
>;

const providerApiKeyRecordChangeSchema = lazySchema(() =>
  z.strictObject({
    providerId: providerIdSchema,
    changeToken: z.string().min(1),
    recordId: z.string().min(1),
    signInNumber: z.string().regex(/^(0|[1-9][0-9]{0,18})$/),
    recordRevision: z.string().regex(/^(0|[1-9][0-9]{0,18})$/),
  }),
);

/** The client sends the key to the broker itself; only the accepted record's numbers reach the computer. */
export const providersSettleApiKeyChangeRequestSchema = lazySchema(() =>
  z.union([
    providerApiKeyRecordChangeSchema.extend({ action: z.literal("set") }),
    providerApiKeyRecordChangeSchema.extend({ action: z.literal("clear") }),
    // A key held only on this computer has no broker record to remove.
    providerApiKeyRecordChangeSchema.extend({
      action: z.literal("clear"),
      recordId: z.null(),
      signInNumber: z.null(),
      recordRevision: z.null(),
    }),
  ]),
);
export type ProvidersSettleApiKeyChangeRequest = z.infer<
  typeof providersSettleApiKeyChangeRequestSchema
>;

export const providersSettleApiKeyChangeResponseSchema = lazySchema(() =>
  providersSetApiKeyResponseSchema.extend({
    result: z.enum([
      "installed",
      "unchanged",
      "kept-local",
      "refused",
      "dropped",
      "unavailable",
    ]),
  }),
);
export type ProvidersSettleApiKeyChangeResponse = z.infer<
  typeof providersSettleApiKeyChangeResponseSchema
>;

export const providersClearApiKeyRequestSchema = lazySchema(() =>
  z.object({
    providerId: providerIdSchema,
  }),
);
export const providersClearApiKeyRequestSchemaV10 = lazySchema(() =>
  z.strictObject({
    providerId: providerIdSchemaV10,
  }),
);
export type ProvidersClearApiKeyRequest = z.infer<
  typeof providersClearApiKeyRequestSchema
>;

export const providersClearApiKeyResponseSchema = lazySchema(() =>
  z.object({
    state: providerMutationCliStateSchemaV21,
  }),
);
export const providersClearApiKeyResponseSchemaV20 = lazySchema(() =>
  z.object({
    state: providerMutationCliStateSchemaV20,
  }),
);
export const providersClearApiKeyResponseSchemaV10 = lazySchema(() =>
  z.object({
    state: providerCliStateSchemaV10,
  }),
);
export type ProvidersClearApiKeyResponse = z.infer<
  typeof providersClearApiKeyResponseSchema
>;

/**
 * The 2.0 and 2.1 request, FROZEN when 2.2 opened (both are released). The
 * provider id stays the live enum by reference, as it was while 2.1 was the
 * head.
 */
export const providersSetEnvOverrideRequestSchemaV21 = lazySchema(() =>
  z.object({
    providerId: providerIdSchema,
    key: z.string().min(1),
    // null = explicit unset; a string sets the value.
    value: z.string().nullable(),
  }),
);
export type ProvidersSetEnvOverrideRequestV21 = z.infer<
  typeof providersSetEnvOverrideRequestSchemaV21
>;

/** `providers.setEnvOverride@2.2` as released, with the inert grant field. */
export const providersSetEnvOverrideRequestSchema = lazySchema(() =>
  z.object({
    providerId: providerIdSchema,
    key: z.string().min(1),
    // null = explicit unset; a string sets the value.
    value: z.string().nullable(),
    executableWriteGrant: releasedExecutableWriteGrantSchema,
  }),
);
export const providersSetEnvOverrideRequestSchemaV10 = lazySchema(() =>
  z.strictObject({
    providerId: providerIdSchemaV10,
    key: z.string().min(1),
    value: z.string().nullable(),
  }),
);
export type ProvidersSetEnvOverrideRequest = z.infer<
  typeof providersSetEnvOverrideRequestSchema
>;

export const providersSetEnvOverrideResponseSchema = lazySchema(() =>
  z.object({
    state: providerMutationCliStateSchemaV21,
  }),
);
export const providersSetEnvOverrideResponseSchemaV20 = lazySchema(() =>
  z.object({
    state: providerMutationCliStateSchemaV20,
  }),
);
export const providersSetEnvOverrideResponseSchemaV10 = lazySchema(() =>
  z.object({
    state: providerCliStateSchemaV10,
  }),
);
export type ProvidersSetEnvOverrideResponse = z.infer<
  typeof providersSetEnvOverrideResponseSchema
>;

export const providersDeleteEnvOverrideRequestSchema = lazySchema(() =>
  z.object({
    providerId: providerIdSchema,
    key: z.string().min(1),
  }),
);
export const providersDeleteEnvOverrideRequestSchemaV10 = lazySchema(() =>
  z.strictObject({
    providerId: providerIdSchemaV10,
    key: z.string().min(1),
  }),
);
export type ProvidersDeleteEnvOverrideRequest = z.infer<
  typeof providersDeleteEnvOverrideRequestSchema
>;

export const providersDeleteEnvOverrideResponseSchema = lazySchema(() =>
  z.object({
    state: providerMutationCliStateSchemaV21,
  }),
);
export const providersDeleteEnvOverrideResponseSchemaV20 = lazySchema(() =>
  z.object({
    state: providerMutationCliStateSchemaV20,
  }),
);
export const providersDeleteEnvOverrideResponseSchemaV10 = lazySchema(() =>
  z.object({
    state: providerCliStateSchemaV10,
  }),
);
export type ProvidersDeleteEnvOverrideResponse = z.infer<
  typeof providersDeleteEnvOverrideResponseSchema
>;

/** Frozen `providers.detectVersion@1.0` request. */
export const providersDetectVersionRequestSchemaV10 = lazySchema(() =>
  z.object({
    candidatePath: z.string().min(1),
  }),
);

/** Frozen `providers.detectVersion@1.0` response. */
export const providersDetectVersionResponseSchemaV10 = lazySchema(() =>
  z.object({
    executable: z.boolean(),
    version: z.string().nullable(),
  }),
);

/**
 * `providers.detectVersion@1.1` names the provider the path is for. A provider
 * whose save checks the binary's identity (Antigravity's `agy`) is previewed
 * by that same check; `null` keeps the plain executable and version probe.
 */
export const providersDetectVersionRequestSchema = lazySchema(() =>
  z.object({
    candidatePath: z.string().min(1),
    providerId: providerIdSchema.nullable(),
  }),
);
export type ProvidersDetectVersionRequest = z.infer<
  typeof providersDetectVersionRequestSchema
>;

/**
 * `refusal` is the sentence saving this path would be refused with, and
 * `version` is then `null`: a binary the save refuses is never "detected".
 */
export const providersDetectVersionResponseSchema = lazySchema(() =>
  z.object({
    executable: z.boolean(),
    version: z.string().nullable(),
    refusal: z.string().nullable(),
  }),
);
export type ProvidersDetectVersionResponse = z.infer<
  typeof providersDetectVersionResponseSchema
>;

/**
 * Frozen `providers.startLogin@1.0` request/response (classic provider OAuth).
 */
export const providersStartLoginRequestSchemaV10 = lazySchema(() =>
  z.object({
    providerId: providerIdSchema,
  }),
);
export type ProvidersStartLoginRequestV10 = z.infer<
  typeof providersStartLoginRequestSchemaV10
>;

export const providersStartLoginResponseSchemaV10 = lazySchema(() =>
  z.object({
    url: z.string().nullable(),
    started: z.boolean(),
  }),
);
export type ProvidersStartLoginResponseV10 = z.infer<
  typeof providersStartLoginResponseSchemaV10
>;

/**
 * `providers.startLogin@1.1` handles classic provider login.
 * MCP authentication uses the optional `providers.mcpAuth@1.0` method.
 */
export const providersStartLoginRequestSchema = lazySchema(() =>
  z.object({
    providerId: providerIdSchema,
  }),
);
export type ProvidersStartLoginRequest = z.infer<
  typeof providersStartLoginRequestSchema
>;

/**
 * `providers.startLogin@1.1` response (classic provider login only).
 */
export const providersStartLoginResponseSchema = lazySchema(() =>
  z.object({
    url: z.string().nullable(),
    started: z.boolean(),
  }),
);
export type ProvidersStartLoginResponse = z.infer<
  typeof providersStartLoginResponseSchema
>;

/**
 * Frozen `providers.awaitLogin@2.0` request (classic provider-child await).
 */
export const providersAwaitLoginRequestSchemaV20 = lazySchema(() =>
  z.object({
    providerId: providerIdSchema,
  }),
);
export type ProvidersAwaitLoginRequestV20 = z.infer<
  typeof providersAwaitLoginRequestSchemaV20
>;

/**
 * `startLogin@1.1` targets the selected binary and directory by default.
 * Specify either `profileId` to reauthenticate in a managed directory or
 * `createProfile` to prepare a new directory before starting login. The
 * provider's seeding rules determine what it inherits from ambient.
 * Creation wins if both are supplied.
 *
 * Only Claude creation honors `shareSkillsAndPlugins`. It symlinks skills/
 * and plugins/ to ambient when true and copies by default. @1.1 is frozen,
 * so additional keys need a new minor.
 */
export const providersStartLoginRequestSchemaV11 = lazySchema(() =>
  providersStartLoginRequestSchema.extend({
    profileId: z.string().nullable().default(null),
    createProfile: z
      .object({
        // Empty defers naming to the login probe (default email prefix).
        // The host uses a placeholder until then. Rename via `profileAction`.
        // Cap hostile labels to protect registry size and layout.
        label: z.string().max(64),
        shareSkillsAndPlugins: z.boolean().default(false),
      })
      .nullable()
      .default(null),
  }),
);
export type ProvidersStartLoginRequestV11 = z.infer<
  typeof providersStartLoginRequestSchemaV11
>;

/** A caller's claim on a shared login. Null preserves released-client behavior. */
export const providersStartLoginRequestSchemaV14 = lazySchema(() =>
  providersStartLoginRequestSchemaV11.extend({
    holderId: z.string().min(1).max(128).nullable().default(null),
  }),
);
export type ProvidersStartLoginRequestV14 = z.infer<
  typeof providersStartLoginRequestSchemaV14
>;

/** A destination target is never inferred from an ordinary profile id. */
export const providerLoginTargetSchema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    z.object({
      kind: z.literal("environment"),
      environmentId: z.string().min(1),
      profileId: z.string().min(1).nullable().default(null),
    }),
    z.object({
      kind: z.literal("leave-to-local"),
      profileId: z.string().min(1),
    }),
  ]),
);
export type ProviderLoginTarget = z.infer<typeof providerLoginTargetSchema>;

/** Null preserves ordinary login; invalid targets must never become null. */
export const providersStartLoginRequestSchemaV15 = lazySchema(() =>
  providersStartLoginRequestSchemaV14.extend({
    target: providerLoginTargetSchema.nullable().default(null),
  }),
);
export type ProvidersStartLoginRequestV15 = z.infer<
  typeof providersStartLoginRequestSchemaV15
>;

/** The first start line that validates a listed target at its route claim. */
export const PROVIDERS_LISTED_SIGN_IN_START_MINOR = 6;

/** The first `providers.startLogin` minor that accepts `antigravityMethod`. */
export const PROVIDERS_ANTIGRAVITY_LOGIN_METHOD_START_MINOR = 8;
export const PROVIDERS_ANTIGRAVITY_LOGIN_METHOD_MIN_VERSION = {
  major: 1,
  minor: PROVIDERS_ANTIGRAVITY_LOGIN_METHOD_START_MINOR,
} as const;

/**
 * `providers.startLogin@1.8` request - adds `antigravityMethod` so an
 * Antigravity CLI sign-in can choose personal Google OAuth or Google Cloud
 * Application Default Credentials. Null/absent preserves personal OAuth (or an
 * existing profile's stored method).
 */
export const providersStartLoginRequestSchemaV18 = lazySchema(() =>
  providersStartLoginRequestSchemaV15.extend({
    antigravityMethod: antigravityLoginMethodSchema.nullable().optional(),
  }),
);
export type ProvidersStartLoginRequestV18 = z.infer<
  typeof providersStartLoginRequestSchemaV18
>;

/** A listed sign-in repeats its selected ID in the environment destination. */
export function listedProviderSignInTarget(
  request: ProvidersStartLoginRequestV15,
): { readonly environmentId: string; readonly profileId: string } | null {
  const { target, profileId } = request;
  return target?.kind === "environment" &&
    profileId !== null &&
    profileId === target.profileId
    ? { environmentId: target.environmentId, profileId }
    : null;
}

/**
 * `providers.startLogin@1.1` response - echoes the profile this login
 * targeted, so a `createProfile` caller learns the host-minted id without a
 * separate round-trip. `null` for a legacy (no-profile-override) login,
 * mirroring the request's `null` default.
 */
export const providersStartLoginResponseSchemaV11 = lazySchema(() =>
  providersStartLoginResponseSchema.extend({
    profileId: z.string().nullable().default(null),
  }),
);
export type ProvidersStartLoginResponseV11 = z.infer<
  typeof providersStartLoginResponseSchemaV11
>;

/**
 * Why a headless login did not start, when `started` is false for a reason
 * the GUI can act on. Null on success and on the generic "did not start"
 * path (unresolvable binary, cancelled before spawn, …).
 *
 * `device_auth_unavailable`: we spawned `login --device-auth` and the CLI
 * printed the localhost-callback flow instead. Codex does this when ChatGPT
 * device-code login is not enabled for the account/workspace.
 *
 * `device_code_missing`: we scraped an external device URL but no user code
 * before the URL-grace timer. A slow Codex print must not read as "the
 * provider tooling is unavailable".
 */
export const providerLoginFailureSchema = lazySchema(() =>
  z.enum(["device_auth_unavailable", "device_code_missing"]),
);
export type ProviderLoginFailure = z.infer<typeof providerLoginFailureSchema>;

/**
 * `providers.startLogin@1.2` response - adds the device-code user code and a
 * typed failure. Request is unchanged from v1.1. Codex `--device-auth` prints
 * `https://auth.openai.com/codex/device` and a separate one-time code; stuffing
 * the code into `url` would break `openLink`. `.default(null)` so a v1.1 body
 * is a valid v1.2 body.
 */
export const providersStartLoginResponseSchemaV12 = lazySchema(() =>
  providersStartLoginResponseSchemaV11.extend({
    userCode: z.string().nullable().default(null),
    failure: providerLoginFailureSchema.nullable().default(null),
  }),
);
export type ProvidersStartLoginResponseV12 = z.infer<
  typeof providersStartLoginResponseSchemaV12
>;

/**
 * While `started` is false, `pending` means call `startLogin` again.
 * It is null on success and final outcomes, including `failure`.
 *
 * `pack_preparing` prioritizes the missing binary's download. Repeating
 * reports `pack.percent` and starts login when ready.
 *
 * `starting` keeps the child alive while it prepares a URL beyond one
 * call's budget. Antigravity's server can take 36 to 42 s to initialize
 * on Windows. Repeat the request unchanged to reuse the child and profile.
 * Match `profileId` or the creation label and sharing choice, including
 * the Antigravity login method where applicable. Release the child with
 * `cancelLogin` when you stop asking.
 */
export const providerLoginPendingSchema = lazySchema(() =>
  z.enum(["pack_preparing", "starting"]),
);
export type ProviderLoginPending = z.infer<typeof providerLoginPendingSchema>;

/**
 * A resolved binary leaves pack null. A null reason means `pack_preparing`,
 * with unknown percent while queued or when a sibling owns the transfer.
 * A non-null reason ends this login attempt. Use this call's install reason
 * because the cached list may be stale. A non-null `retryAtMs` gives the
 * earliest automatic retry time in epoch ms. Use `ensurePack` for manual
 * retry when the reason allows it.
 *
 * Fields fall back independently. Unrecognized reasons remain failures
 * (`unknown`) so callers cannot mistake them for progress.
 */
export const providerLoginPackSchema = lazySchema(() =>
  z.object({
    percent: z.number().min(0).max(100).nullable().catch(null),
    reason: providerManagedInstallErrorReasonSchema.nullable().catch("unknown"),
    retryAtMs: z.number().int().nonnegative().nullable().catch(null),
  }),
);
export type ProviderLoginPack = z.infer<typeof providerLoginPackSchema>;

/**
 * @1.3 keeps the @1.1 request. An @1.2 decoder strips the new pending and
 * pack keys, seeing a pending login as `started: false` without failure.
 * The child survives for reattachment. Missing or invalid fields fall back
 * to null. An unknown pending value carries no promise that retry helps.
 */
export const providersStartLoginResponseSchemaV13 = lazySchema(() =>
  providersStartLoginResponseSchemaV12.extend({
    pending: providerLoginPendingSchema.nullable().catch(null),
    pack: providerLoginPackSchema.nullable().catch(null),
  }),
);
export type ProvidersStartLoginResponseV13 = z.infer<
  typeof providersStartLoginResponseSchemaV13
>;

/** A targeted login refused before any provider child or staging home exists. */
export const providerLoginTargetRefusalSchema = lazySchema(() =>
  z.enum([
    "unsupported-computer",
    "not-authorized",
    "target-unavailable",
    "target-removed",
    "invalid-leave-profile",
    "not-available-yet",
  ]),
);
export type ProviderLoginTargetRefusal = z.infer<
  typeof providerLoginTargetRefusalSchema
>;

export const providersStartLoginResponseSchemaV15 = lazySchema(() =>
  providersStartLoginResponseSchemaV13.extend({
    targetRefusal: providerLoginTargetRefusalSchema
      .nullable()
      .optional()
      .catch(null),
  }),
);
export type ProvidersStartLoginResponseV15 = z.infer<
  typeof providersStartLoginResponseSchemaV15
>;

/**
 * Antigravity's started or attached login attempt accepts a pasted code when
 * true. Null means the attempt is unknown or not applicable to the provider.
 */
export const providersStartLoginResponseSchemaV17 = lazySchema(() =>
  providersStartLoginResponseSchemaV15.extend({
    acceptsCode: z.boolean().nullable(),
  }),
);
export type ProvidersStartLoginResponseV17 = z.infer<
  typeof providersStartLoginResponseSchemaV17
>;

/**
 * Wait for the `startLogin` child to finish and re-probe auth instead of
 * polling. MCP auth uses `providers.awaitMcpAuth`. Match the profile that
 * started login. @2.0 → @2.1 fills a null `profileId`, and the v2 → v1
 * bridge must drop it before strict parsing.
 */
export const providersAwaitLoginRequestSchemaV22 = lazySchema(() =>
  z.object({
    providerId: providerIdSchema,
    profileId: z.string().nullable().default(null),
  }),
);
/** Frozen 2.3 and 2.4 request. */
export const providersAwaitLoginRequestSchemaV23 = lazySchema(() =>
  z.object({
    ...providersAwaitLoginRequestSchemaV22.shape,
    lastSeenReaderCount: z.number().int().nonnegative().nullable().optional(),
  }),
);
/**
 * `recordedOperationId`: the `signInRequest.operationId` the caller recorded at authn;
 * absent reads null, and an id not this sign-in's own is ignored.
 */
export const providersAwaitLoginRequestSchema = lazySchema(() =>
  z.object({
    ...providersAwaitLoginRequestSchemaV23.shape,
    recordedOperationId: z.uuid().nullable().optional(),
  }),
);
export const providersAwaitLoginRequestSchemaV10 = lazySchema(() =>
  z.strictObject({
    providerId: providerIdSchemaV10,
  }),
);
export type ProvidersAwaitLoginRequest = z.infer<
  typeof providersAwaitLoginRequestSchema
>;

/**
 * Consent can succeed before the provider refuses the account, e.g. when
 * Google requires verification for Antigravity. The account stays unchanged.
 * Render the provider's reason as plain text, never markup. The host checks
 * that `actionUrl` uses HTTPS and a provider sign-in host, or sends null
 * when no link was offered.
 */
export const providerLoginRefusalSchema = lazySchema(() =>
  z.object({
    reason: z.string(),
    actionUrl: z.string().nullable(),
  }),
);
export type ProviderLoginRefusal = z.infer<typeof providerLoginRefusalSchema>;

/**
 * Frozen `providers.awaitLogin@2.1` response. Released, so it never grows:
 * the refusal below is 2.2's. Keep construction inside the lazy factory.
 */
export const providersAwaitLoginResponseSchemaV21 = lazySchema(() =>
  z.object({
    // A null state means incomplete login. Return it when no child was
    // pending or an approved login could not be installed. Re-probing the
    // previous account could imply success. Otherwise re-probe on exit.
    state: providerMutationCliStateSchemaV21.nullable(),
    // From @2.1, creation discards a duplicate pending profile and returns
    // the active profile's ID here.
    existingProfileId: z.string().nullable().default(null),
    // After submission, a nonzero exit without confirmed auth signals
    // rejection unless the host requested termination. This lets the GUI
    // bound automatic restarts. False covers
    // success, no pending login and older hosts that omit the field.
    codeRejected: z.boolean().default(false),
  }),
);

/**
 * `providers.awaitLogin@2.2` response. Returns the re-probed `state`, and
 * `refusal` when the provider turned the sign-in away.
 */
export const providersAwaitLoginResponseSchemaV22 = lazySchema(() =>
  z.object({
    ...providersAwaitLoginResponseSchemaV21.shape,
    // A post-consent refusal leaves `state` null to avoid showing the old
    // account. @2.1 drops the refusal but still sees an incomplete login.
    refusal: providerLoginRefusalSchema.nullable().default(null),
  }),
);
export const providerLoginInstallationSchema = lazySchema(() =>
  z.object({
    kind: z.literal("waiting-for-readers"),
    admissionId: z.string(),
    count: z.number().int().positive(),
  }),
);
export type ProviderLoginInstallation = z.infer<
  typeof providerLoginInstallationSchema
>;

/** Frozen 2.3 response: installation means waiting for readers, not the list. */
export const providersAwaitLoginResponseSchemaV23 = lazySchema(() =>
  z.object({
    ...providersAwaitLoginResponseSchemaV22.shape,
    installation: providerLoginInstallationSchema
      .nullable()
      .optional()
      .catch(null),
  }),
);

/** Frozen 2.4–2.6 profile outcomes. */
export const providerLoginProfileOutcomeSchemaV26 = lazySchema(() =>
  z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("waiting-for-profile") }),
    z.object({ kind: z.literal("account-mismatch") }),
    z.object({ kind: z.literal("account-unproven") }),
    z.object({
      kind: z.literal("target-refused"),
      reason: z.enum([
        "not-authorized",
        "target-unavailable",
        "target-removed",
        "offer-refused",
      ]),
    }),
    z.object({
      kind: z.literal("staged-for-leave"),
      profileId: z.string().min(1),
    }),
    z.object({
      kind: z.literal("signed-in"),
      profileId: z.string().min(1),
    }),
    z.object({
      kind: z.literal("already-signed-in"),
      profileId: z.string().min(1),
    }),
  ]),
);
/**
 * Signed-in ids name destination list rows; a leave-staged id names the exact folder,
 * which may be an alias in the list, not its admission handle.
 */
export const providerLoginProfileOutcomeSchema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("waiting-for-profile") }),
    z.object({ kind: z.literal("account-mismatch") }),
    z.object({ kind: z.literal("account-unproven") }),
    z.object({
      kind: z.literal("target-refused"),
      reason: z.enum([
        "not-authorized",
        "target-unavailable",
        "target-removed",
        "offer-refused",
        "profile-sign-out-in-progress",
      ]),
    }),
    z.object({
      kind: z.literal("staged-for-leave"),
      profileId: z.string().min(1),
    }),
    z.object({
      kind: z.literal("signed-in"),
      profileId: z.string().min(1),
      restoredExisting: z.literal(true).optional(),
    }),
    z.object({
      kind: z.literal("already-signed-in"),
      profileId: z.string().min(1),
    }),
  ]),
);
export type ProviderLoginProfileOutcome = z.infer<
  typeof providerLoginProfileOutcomeSchema
>;

export const providersAwaitLoginResponseSchemaV24 = lazySchema(() =>
  providersAwaitLoginResponseSchemaV23.extend({
    profileOutcome: providerLoginProfileOutcomeSchemaV26
      .nullable()
      .optional()
      .catch(null),
  }),
);

/**
 * Recorded at authn before the computer uploads a completed sign-in; `operationId` is
 * the computer's transfer id. Sent only on an unfinished answer: a reader seeing both
 * takes `profileOutcome`. No email, account id, path or token.
 */
export const providerLoginSignInRequestSchema = lazySchema(() =>
  z.object({
    operationId: z.uuid(),
    environmentId: z.string(),
    sourceHostId: z.string(),
    sourceSharingGeneration: z.number().int().nonnegative(),
    harnessId: z.string().regex(/^[a-z][a-z0-9-]{0,63}$/),
  }),
);
export type ProviderLoginSignInRequest = z.infer<
  typeof providerLoginSignInRequestSchema
>;

export const providersAwaitLoginResponseSchemaV25 = lazySchema(() =>
  providersAwaitLoginResponseSchemaV24.extend({
    // Absent stays absent and unreadable parses as null, as `profileOutcome`
    // does; a reader takes either as null (`?? null`).
    signInRequest: providerLoginSignInRequestSchema
      .nullable()
      .optional()
      .catch(null),
  }),
);
export const providersAwaitLoginResponseSchemaV26 = lazySchema(() =>
  providersAwaitLoginResponseSchemaV25.extend({
    // The environment of the original recorded or recovered sign-in.
    profileOutcomeEnvironmentId: z.string().min(1).optional(),
  }),
);
export const providersAwaitLoginResponseSchema = lazySchema(() =>
  providersAwaitLoginResponseSchemaV26.extend({
    profileOutcome: providerLoginProfileOutcomeSchema
      .nullable()
      .optional()
      .catch(null),
  }),
);
export const providersAwaitLoginResponseSchemaV20 = lazySchema(() =>
  z.object({
    state: providerMutationCliStateSchemaV20.nullable(),
  }),
);
export const providersAwaitLoginResponseSchemaV10 = lazySchema(() =>
  z.object({
    state: providerCliStateSchemaV10.nullable(),
  }),
);
export type ProvidersAwaitLoginResponse = z.infer<
  typeof providersAwaitLoginResponseSchema
>;

/**
 * `awaitLogin` can stay silent past the transport's ~30 s frame timeout.
 * For stdin sign-ins, `touchLogin` and `submitLoginCode` reset the rolling
 * deadline to three minutes, capped at 15 minutes from spawn. Browser
 * callbacks keep the provider's deadline. Allow 16 minutes for the client
 * response frame to include the bounded auth re-probe. Keep the host
 * deadline strictly below this budget.
 */
export const PROVIDERS_AWAIT_LOGIN_RESPONSE_BUDGET_MS = 16 * 60_000;

/**
 * Frozen `providers.cancelLogin@1.0` request/response.
 */
export const providersCancelLoginRequestSchemaV10 = lazySchema(() =>
  z.object({
    providerId: providerIdSchema,
  }),
);
export type ProvidersCancelLoginRequestV10 = z.infer<
  typeof providersCancelLoginRequestSchemaV10
>;

export const providersCancelLoginResponseSchemaV10 = lazySchema(() =>
  z.object({
    cancelled: z.boolean(),
  }),
);
export type ProvidersCancelLoginResponseV10 = z.infer<
  typeof providersCancelLoginResponseSchemaV10
>;

/**
 * `providers.cancelLogin@1.1` request (classic provider login only).
 */
export const providersCancelLoginRequestSchema = lazySchema(() =>
  z.object({
    providerId: providerIdSchema,
  }),
);
export type ProvidersCancelLoginRequest = z.infer<
  typeof providersCancelLoginRequestSchema
>;

// @1.1 targets the same profile as `startLogin`. Null preserves the
// unscoped behavior for older callers.
export const providersCancelLoginRequestSchemaV11 = lazySchema(() =>
  providersCancelLoginRequestSchema.extend({
    profileId: z.string().nullable().default(null),
  }),
);
export type ProvidersCancelLoginRequestV11 = z.infer<
  typeof providersCancelLoginRequestSchemaV11
>;

/** Release one caller's claim; a null holder keeps the legacy scope cancel. */
export const providersCancelLoginRequestSchemaV12 = lazySchema(() =>
  providersCancelLoginRequestSchemaV11.extend({
    holderId: z.string().min(1).max(128).nullable().default(null),
  }),
);
export type ProvidersCancelLoginRequestV12 = z.infer<
  typeof providersCancelLoginRequestSchemaV12
>;

/**
 * `providers.cancelLogin@1.1` response (classic provider login only).
 */
export const providersCancelLoginResponseSchema = lazySchema(() =>
  z.object({
    cancelled: z.boolean(),
  }),
);
export type ProvidersCancelLoginResponse = z.infer<
  typeof providersCancelLoginResponseSchema
>;

// ── Dedicated native methods (optional capability channel) ─────────────────
//
// Keep native actions off frozen login and enablement methods. Older hosts
// report `unsupported` per call with upgrade guidance so negotiation can
// succeed. Resolvers return a non-null result (including typed errors and
// unsupported outcomes) or throw.

/** `providers.mcpAuth@1.0` request - the full MCP auth action set. */
export const providersMcpAuthRequestSchema = lazySchema(() =>
  z.object({
    providerId: providerIdSchema,
    action: nativeAuthActionSchema,
  }),
);
export type ProvidersMcpAuthRequest = z.infer<
  typeof providersMcpAuthRequestSchema
>;

/** `providers.mcpAuth@1.0` response. */
export const providersMcpAuthResponseSchema = lazySchema(() =>
  z.object({
    result: nativeAuthResultSchema,
  }),
);
export type ProvidersMcpAuthResponse = z.infer<
  typeof providersMcpAuthResponseSchema
>;

/**
 * `providers.awaitMcpAuth@1.0` request - a **bounded status poll** (well under
 * the 30s unary frame deadline), never a long poll. The host pending-auth
 * registry (R02) owns concurrency.
 */
export const providersAwaitMcpAuthRequestSchema = lazySchema(() =>
  z.object({
    providerId: providerIdSchema,
    context: nativeAuthPollContextSchema,
  }),
);
export type ProvidersAwaitMcpAuthRequest = z.infer<
  typeof providersAwaitMcpAuthRequestSchema
>;

/** `providers.awaitMcpAuth@1.0` response. */
export const providersAwaitMcpAuthResponseSchema = lazySchema(() =>
  z.object({
    result: nativeAuthResultSchema,
  }),
);
export type ProvidersAwaitMcpAuthResponse = z.infer<
  typeof providersAwaitMcpAuthResponseSchema
>;

/**
 * Frozen @1.1 includes MCP remedies. `nativeMutationSchema` enforces the
 * `scope`/`workspaceRoot` invariant, so the envelope needs no XOR check.
 */
export const providersNativeMutateRequestSchemaV11 = lazySchema(() =>
  z.object({
    providerId: providerIdSchema,
    mutation: nativeMutationSchema,
  }),
);
export type ProvidersNativeMutateRequestV11 = z.infer<
  typeof providersNativeMutateRequestSchemaV11
>;

/**
 * Released @1.3/@1.4 requests retain their inert grant carrier so a nonnull
 * legacy body reaches the historical refusal. @1.5 keeps that field for
 * additive minor negotiation; current callers send null and no host reads it.
 */
export const providersNativeMutateRequestSchema = lazySchema(() =>
  z.object({
    providerId: providerIdSchema,
    mutation: nativeMutationSchemaV12,
    executableWriteGrant: releasedExecutableWriteGrantSchema,
  }),
);
export const providersNativeMutateRequestSchemaV10Preimage = lazySchema(() =>
  z.object({
    providerId: providerIdSchema,
    mutation: nativeMutationSchemaV10Preimage,
  }),
);
export type ProvidersNativeMutateRequest = z.infer<
  typeof providersNativeMutateRequestSchema
>;

/**
 * `providers.nativeMutate@1.4` request: `@1.3` plus `expectedEnvironmentId`,
 * the environment the caller is editing. Null writes wherever this host
 * writes; an id is refused with `environment_mismatch` unless this host
 * serves that environment when it writes.
 */
export const providersNativeMutateRequestSchemaV14 = lazySchema(() =>
  providersNativeMutateRequestSchema.extend({
    expectedEnvironmentId: z.string().min(1).nullable().default(null),
  }),
);
export type ProvidersNativeMutateRequestV14 = z.infer<
  typeof providersNativeMutateRequestSchemaV14
>;

/** The field is on the arm, not on the request. */
export const providersNativeMutateRequestSchemaV15 = lazySchema(() =>
  providersNativeMutateRequestSchemaV14.extend({
    mutation: nativeMutationSchemaV15,
  }),
);
export type ProvidersNativeMutateRequestV15 = z.infer<
  typeof providersNativeMutateRequestSchemaV15
>;

/**
 * `providers.nativeMutate@1.6` request: adds optional per-account targeting so
 * account-scoped providers (Antigravity) never fall through to an implicit
 * Terminal account.
 */
export const providersNativeMutateRequestSchemaV16 = lazySchema(() =>
  providersNativeMutateRequestSchemaV15.extend({
    account: providerNativeAccountSelectorSchema.nullable().optional(),
  }),
);
export type ProvidersNativeMutateRequestV16 = z.infer<
  typeof providersNativeMutateRequestSchemaV16
>;

/** Guarded removals require the 1.7 send floor, since older parsers strip the guard. */
export const providersNativeMutateRequestSchemaV17 = lazySchema(() =>
  providersNativeMutateRequestSchemaV16
    .extend({
      expectedSkillRemovalId: providerSkillRemovalIdSchema.optional(),
    })
    .refine(
      ({ expectedSkillRemovalId, mutation }) =>
        expectedSkillRemovalId === undefined ||
        (mutation.kind === "skills" && mutation.mutation.action === "remove"),
      {
        path: ["expectedSkillRemovalId"],
        message: "A folder identity is only valid for skill removal",
      },
    ),
);
export type ProvidersNativeMutateRequestV17 = z.infer<
  typeof providersNativeMutateRequestSchemaV17
>;

/**
 * Echo only the mutated collection to avoid rebuilding the provider catalog.
 */
export const providersNativeMutateResponseSchema = lazySchema(() =>
  z.object({
    result: nativeMutationResultSchema,
  }),
);
export const providersNativeMutateResponseSchemaV10Preimage = lazySchema(() =>
  z.object({ result: nativeMutationResultSchemaV10Preimage }),
);
export const providersNativeMutateResponseSchemaV11Preimage = lazySchema(() =>
  z.object({ result: nativeMutationResultSchemaV11Preimage }),
);
export type ProvidersNativeMutateResponse = z.infer<
  typeof providersNativeMutateResponseSchema
>;

/** `providers.nativeMutate@1.4` response: the result may be `environment_mismatch`. */
export const providersNativeMutateResponseSchemaV14 = lazySchema(() =>
  z.object({ result: nativeMutationResultSchemaV14 }),
);
export type ProvidersNativeMutateResponseV14 = z.infer<
  typeof providersNativeMutateResponseSchemaV14
>;

/** `providers.nativeMutate@1.5` response: the promote arm's seven codes. */
export const providersNativeMutateResponseSchemaV15 = lazySchema(() =>
  z.object({ result: nativeMutationResultSchemaV15 }),
);
export type ProvidersNativeMutateResponseV15 = z.infer<
  typeof providersNativeMutateResponseSchemaV15
>;

// ── Model providers (optional capability channel) ──────────────────────────
//
// Model credentials have neither MCP project scope nor a server name. Keep
// them off the frozen native carriers. Older hosts report `unsupported`
// per call with upgrade guidance so negotiation succeeds. Return a non-null
// result (including typed errors and unsupported outcomes) or throw.

/**
 * `providers.listModelProviders@1.0` request. `providerId` is the Traycer
 * provider whose settings tab is open - the `opencode` module today, and the
 * host gates the capability to it.
 */
export const providersListModelProvidersRequestSchema = lazySchema(() =>
  z.object({
    providerId: providerIdSchema,
  }),
);
export type ProvidersListModelProvidersRequest = z.infer<
  typeof providersListModelProvidersRequestSchema
>;

/** `providers.listModelProviders@1.0` frozen response (before `origin`). */
export const providersListModelProvidersResponseSchemaV10 = lazySchema(() =>
  z.object({
    result: modelProvidersListResultSchemaV10,
  }),
);
export type ProvidersListModelProvidersResponseV10 = z.infer<
  typeof providersListModelProvidersResponseSchemaV10
>;

/** `providers.listModelProviders@1.1` live response. */
export const providersListModelProvidersResponseSchema = lazySchema(() =>
  z.object({
    result: modelProvidersListResultSchema,
  }),
);
export type ProvidersListModelProvidersResponse = z.infer<
  typeof providersListModelProvidersResponseSchema
>;

/** `providers.modelProviderAuth@1.0` request - the full auth action set. */
export const providersModelProviderAuthRequestSchema = lazySchema(() =>
  z.object({
    providerId: providerIdSchema,
    action: modelProviderAuthActionSchema,
  }),
);
export type ProvidersModelProviderAuthRequest = z.infer<
  typeof providersModelProviderAuthRequestSchema
>;

/** `providers.modelProviderAuth@1.0` response. */
export const providersModelProviderAuthResponseSchema = lazySchema(() =>
  z.object({
    result: modelProviderAuthResultSchema,
  }),
);
export type ProvidersModelProviderAuthResponse = z.infer<
  typeof providersModelProviderAuthResponseSchema
>;

/**
 * `providers.awaitModelProviderAuth@1.0` request - a **bounded status poll**
 * (well under the 30s unary frame deadline), never a long poll. The host's
 * pending-auth registry owns concurrency and expiry.
 */
export const providersAwaitModelProviderAuthRequestSchema = lazySchema(() =>
  z.object({
    providerId: providerIdSchema,
    context: modelProviderAuthPollContextSchema,
  }),
);
export type ProvidersAwaitModelProviderAuthRequest = z.infer<
  typeof providersAwaitModelProviderAuthRequestSchema
>;

/** `providers.awaitModelProviderAuth@1.0` response. */
export const providersAwaitModelProviderAuthResponseSchema = lazySchema(() =>
  z.object({
    result: modelProviderAuthResultSchema,
  }),
);
export type ProvidersAwaitModelProviderAuthResponse = z.infer<
  typeof providersAwaitModelProviderAuthResponseSchema
>;

/** `providers.cancelModelProviderAuth@1.0` request. */
export const providersCancelModelProviderAuthRequestSchema = lazySchema(() =>
  z.object({
    providerId: providerIdSchema,
    context: modelProviderAuthCancelContextSchema,
  }),
);
export type ProvidersCancelModelProviderAuthRequest = z.infer<
  typeof providersCancelModelProviderAuthRequestSchema
>;

/**
 * Best-effort cancellation drops the local attempt and releases its server
 * lease. Upstream has no OAuth cancel endpoint, so nothing is revoked.
 * `cancelled` is false for completed, expired or superseded attempts even
 * when `result` reports a normal auth state.
 */
export const providersCancelModelProviderAuthResponseSchema = lazySchema(() =>
  z.object({
    cancelled: z.boolean(),
    result: modelProviderAuthResultSchema,
  }),
);
export type ProvidersCancelModelProviderAuthResponse = z.infer<
  typeof providersCancelModelProviderAuthResponseSchema
>;

export type {
  ModelProviderAuthAction,
  ModelProviderAuthCancelContext,
  ModelProviderAuthPollContext,
  ModelProviderAuthResult,
  ModelProvidersListResult,
  NativeAuthAction,
  NativeAuthPollContext,
  NativeAuthResult,
  NativeListQuery,
  NativeListResult,
  NativeMutation,
  NativeMutationResult,
};

/**
 * Submit to the same `profileId` as `startLogin` (null for legacy login).
 * The host routes the paste to the browser callback or the child's stdin.
 * Check `awaitLogin` for the outcome, including `codeRejected`, or follow
 * the fresh login after automatic restart.
 */
export const providersSubmitLoginCodeRequestSchema = lazySchema(() =>
  z.object({
    providerId: providerIdSchema,
    profileId: z.string().nullable().default(null),
    code: z.string(),
  }),
);
export type ProvidersSubmitLoginCodeRequest = z.infer<
  typeof providersSubmitLoginCodeRequestSchema
>;

/**
 * `accepted` acknowledges submission only. The child may rearm after a
 * malformed paste, so await `providers.awaitLogin`. `noActiveLogin` means
 * the target cannot accept input, e.g. after exit, timeout or cancellation.
 * Start a fresh login.
 */
export const providersSubmitLoginCodeResponseSchema = lazySchema(() =>
  z.object({
    outcome: z.enum(["accepted", "noActiveLogin"]),
  }),
);
export type ProvidersSubmitLoginCodeResponse = z.infer<
  typeof providersSubmitLoginCodeResponseSchema
>;

/**
 * Keep a stdin sign-in alive while the user is in the browser. Like code
 * submission, a successful touch resets the timer to three minutes, capped
 * at 15 minutes from spawn. Use the same profile scope as submission.
 * `profileId` is required because no pre-profile request needs a default.
 */
export const providersTouchLoginRequestSchema = lazySchema(() =>
  z.object({
    providerId: providerIdSchema,
    profileId: z.string().nullable(),
  }),
);
export type ProvidersTouchLoginRequest = z.infer<
  typeof providersTouchLoginRequestSchema
>;

/**
 * `extended: false` when no live login child exists for this
 * provider/profile (already finished, cancelled, or timed out) - the
 * caller should stop touching and re-probe instead of retrying.
 */
export const providersTouchLoginResponseSchema = lazySchema(() =>
  z.object({
    extended: z.boolean(),
  }),
);
export type ProvidersTouchLoginResponse = z.infer<
  typeof providersTouchLoginResponseSchema
>;

/**
 * Frozen @1.0 scopes a `terminalLogin` session to an epic. The host must
 * create the PTY to supply the working directory and provider environment
 * (binary path, profile overrides and `COPILOT_AUTO_UPDATE=false`). Plain
 * `terminal.create` would supply only a filtered environment.
 *
 * Apply the initial size while output is buffered to avoid a torn redraw.
 * The client can send 80×24 and resize on mount. Never infer the viewport
 * or suppress resizes based on that initial size.
 *
 * Copilot has no managed profiles. @1.0 omits `profileId` to avoid separate
 * shells for the wire "ambient" and domain null. Normalize those spellings
 * at the resolver boundary on lines supporting managed profiles.
 *
 * Mint a fresh ID on each attempt. Reusing one during the exit grace period
 * can settle readiness against a dead session before command delivery and
 * refocus its dead tile.
 */
export const providersStartTerminalLoginRequestSchema = lazySchema(() =>
  z.object({
    providerId: providerIdSchema,
    epicId: z.string().min(1),
    cols: z.number().int().positive(),
    rows: z.number().int().positive(),
  }),
);
export type ProvidersStartTerminalLoginRequest = z.infer<
  typeof providersStartTerminalLoginRequestSchema
>;

/**
 * @2.0 replaces `epicId` with `scope`, a breaking change. Upgrade @1.0 to
 * epic scope. Refuse downgrades for independent sign-in on the landing
 * page because older hosts have no such panel. Require a nonempty epic ID
 * even though `terminalScopeSchema` accepts empty strings. Otherwise no
 * surface can list the live PTY. Keep @1.0's sizing, profile and session
 * ID rules.
 */
export const providersStartTerminalLoginRequestSchemaV20 = lazySchema(() =>
  z.object({
    providerId: providerIdSchema,
    scope: z.discriminatedUnion("kind", [
      z.object({ kind: z.literal("epic"), epicId: z.string().min(1) }),
      z.object({ kind: z.literal("independent") }),
    ]),
    cols: z.number().int().positive(),
    rows: z.number().int().positive(),
  }),
);
export const providersStartTerminalLoginRequestSchemaV30 = lazySchema(() =>
  providersStartTerminalLoginRequestSchemaV20.extend({
    profileId: z.string().min(1).nullable(),
  }),
);
export type ProvidersStartTerminalLoginRequestV30 = z.infer<
  typeof providersStartTerminalLoginRequestSchemaV30
>;

export const providersCreateKiroProfileRequestSchema = lazySchema(() =>
  z.strictObject({ label: z.string().trim().min(1).max(64) }),
);
export type ProvidersCreateKiroProfileRequest = z.infer<
  typeof providersCreateKiroProfileRequestSchema
>;
export const providersCreateKiroProfileResponseSchema = lazySchema(() =>
  z.strictObject({ profileId: z.string().min(1) }),
);

export type ProvidersStartTerminalLoginRequestV20 = z.infer<
  typeof providersStartTerminalLoginRequestSchemaV20
>;

/**
 * Attach the tile to `sessionId`. Never call `terminal.create` for it.
 * Each click replaces the login because a completed shell has no sign-in
 * state to resume. Close the dead `replacedSessionId` tile before focusing
 * the new one. The first attempt has no predecessor.
 */
export const providersStartTerminalLoginResponseSchema = lazySchema(() =>
  z.object({
    // `useFocusEpicTerminalSession` ignores empty IDs, which would strand
    // an active login PTY without a tile or error.
    sessionId: z.string().min(1),
    replacedSessionId: z.string().nullable(),
  }),
);
export type ProvidersStartTerminalLoginResponse = z.infer<
  typeof providersStartTerminalLoginResponseSchema
>;

/**
 * This method signals user intent without a client flag. Prioritize the
 * pack, clear backoff and return current state without waiting for download.
 * Poll `providers.list` for progress. Automatic polls and boot honor backoff
 * and cannot quarantine unverifiable directories as a manual retry can.
 */
export const providersEnsurePackRequestSchema = lazySchema(() =>
  z.object({
    providerId: providerIdSchema,
  }),
);
export type ProvidersEnsurePackRequest = z.infer<
  typeof providersEnsurePackRequestSchema
>;

/**
 * @1.1 can retry one pack, e.g. `antigravity-cli` without the legacy server.
 * Omission retains @1.0 behavior for every eligible pack of the provider.
 */
export const providersEnsurePackRequestSchemaV11 = lazySchema(() =>
  z.object({
    providerId: providerIdSchema,
    pack: z.string().min(1).optional(),
  }),
);
export type ProvidersEnsurePackRequestV11 = z.infer<
  typeof providersEnsurePackRequestSchemaV11
>;

/**
 * Report `providers.list` state at the kick. Null means no managed pack
 * for this provider on the host. Missing install machinery must throw so
 * clients avoid polling or offering a retry that cannot work.
 */
export const providersEnsurePackResponseSchema = lazySchema(() =>
  z.object({
    managedInstallState: providerManagedInstallStateSchema.nullable(),
  }),
);
export type ProvidersEnsurePackResponse = z.infer<
  typeof providersEnsurePackResponseSchema
>;

// ── v7.0: the four per-pack version-manager methods ────────────────────────
//
// Keep the released `ensurePack` method for handshake compatibility. These
// operations have distinct semantics and optional names, so older hosts
// report `unsupported` per call with upgrade guidance.
//
// Key by `packId` because multiple providers share a machine's pack. Return
// user-actionable refusals as typed row results. Throw for caller errors
// (including unknown IDs) or missing install machinery.

/**
 * Start a specific version's download without changing `current`. Return
 * its state immediately. A sibling's transfer is `downloading` with null
 * percent while progress is unknown.
 *
 * `condemned` is a persisted terminal verdict on this machine. Hide retry.
 * `unfetchable` means missing assets (pruned head or yank tombstone) that
 * may return after a refresh. Certification refusals require a policy or
 * eligibility change before retrying.
 */
export const providersInstallPackVersionRequestSchema = lazySchema(() =>
  z.object({
    packId: z.string().min(1),
    version: z.string().min(1),
  }),
);
export type ProvidersInstallPackVersionRequest = z.infer<
  typeof providersInstallPackVersionRequestSchema
>;

export const providersInstallPackVersionResultSchema = lazySchema(() =>
  z.union([
    z.object({
      ok: z.literal(true),
      installState: providerPackVersionInstallStateSchema,
    }),
    z.object({
      ok: z.literal(false),
      // Preserve each `resolveUserPickedProviderPackTarget` outcome. Map
      // `refused` to `invalid-version` and `ineligible` to its certification
      // reason. Versions below the baked pin still undergo certification.
      // Keep policy refusals distinct from missing assets (`unfetchable`)
      // and digest-verified but defective bytes (`condemned`). Render the
      // certification copy from the code. Reserve `detail` for operators.
      code: z.enum([
        "condemned",
        "unfetchable",
        "invalid-version",
        "below-security-floor",
        "host-ineligible",
        "yanked",
      ]),
      detail: z.string().nullable(),
    }),
  ]),
);
export type ProvidersInstallPackVersionResult = z.infer<
  typeof providersInstallPackVersionResultSchema
>;

export const providersInstallPackVersionResponseSchema = lazySchema(() =>
  z.object({
    result: providersInstallPackVersionResultSchema,
  }),
);
export type ProvidersInstallPackVersionResponse = z.infer<
  typeof providersInstallPackVersionResponseSchema
>;

/**
 * Despite `ok: false`, `deferred-locked` queues removal for boot GC when
 * Windows or a turnover-only pack locks the binary. Show pending removal.
 * For `is-current`, switch versions first. `holder-reserved` lasts for the
 * pinning session. `quarantine-reserved` preserves evidence of a failed
 * verification.
 */
export const providersRemovePackVersionRequestSchema = lazySchema(() =>
  z.object({
    packId: z.string().min(1),
    version: z.string().min(1),
  }),
);
export type ProvidersRemovePackVersionRequest = z.infer<
  typeof providersRemovePackVersionRequestSchema
>;

export const providersRemovePackVersionResultSchema = lazySchema(() =>
  z.union([
    z.object({ ok: z.literal(true) }),
    z.object({
      ok: z.literal(false),
      code: z.enum([
        "is-current",
        "holder-reserved",
        "quarantine-reserved",
        "deferred-locked",
      ]),
      detail: z.string().nullable(),
    }),
  ]),
);
export type ProvidersRemovePackVersionResult = z.infer<
  typeof providersRemovePackVersionResultSchema
>;

export const providersRemovePackVersionResponseSchema = lazySchema(() =>
  z.object({
    result: providersRemovePackVersionResultSchema,
  }),
);
export type ProvidersRemovePackVersionResponse = z.infer<
  typeof providersRemovePackVersionResponseSchema
>;

/**
 * A user pin takes precedence even below the baked pin. Notify about newer
 * versions without staging them. Null restores automatic selection.
 *
 * Enforce signed `below-security-floor` and `host-ineligible` refusals on
 * the host even for stale callers. Unlike yanked or uncertified installed
 * copies, those versions cannot become durable pins or `current`.
 *
 * Write the pin first so a crash converges toward it on the next tick.
 * Reverify the target under the install lock before moving `current`.
 * On failure roll back the pin and report `verification-failed` so the
 * panel can distinguish rollback from initial refusal.
 */
export const providersUsePackVersionRequestSchema = lazySchema(() =>
  z.object({
    packId: z.string().min(1),
    // Null clears the pin and returns the pack to auto.
    version: z.string().min(1).nullable(),
  }),
);
export type ProvidersUsePackVersionRequest = z.infer<
  typeof providersUsePackVersionRequestSchema
>;

/**
 * The `pack_policy` item the app expects the host to propose, so it recognises its own
 * hold; null (and the upgrade's fill) expects no proposal. The host proposes what it
 * computes and never writes this over it; a difference waits in the review list.
 */
export const providersPackPolicyStatementSchema = lazySchema(() =>
  z
    .object({
      pinnedVersion: z.string().min(1).nullable(),
      autoDownload: z.boolean(),
    })
    .nullable(),
);
export type ProvidersPackPolicyStatement = z.infer<
  typeof providersPackPolicyStatementSchema
>;

/** v1.2 adds `policy`: `{ pinnedVersion: version, autoDownload }`. */
export const providersUsePackVersionRequestSchemaV12 = lazySchema(() =>
  providersUsePackVersionRequestSchema.extend({
    policy: providersPackPolicyStatementSchema,
  }),
);
export type ProvidersUsePackVersionRequestV12 = z.infer<
  typeof providersUsePackVersionRequestSchemaV12
>;

export const providersUsePackVersionResultSchemaV10 = lazySchema(() =>
  z.union([
    z.object({
      ok: z.literal(true),
      // The pin as it now stands durably - null after a clear. Echoed rather
      // than assumed by the caller so a client that raced another host's write
      // re-renders the truth instead of its own optimistic guess.
      pinnedVersion: z.string().nullable(),
    }),
    z.object({
      ok: z.literal(false),
      code: z.enum([
        "verification-failed",
        "below-security-floor",
        "host-ineligible",
      ]),
      detail: z.string().nullable(),
    }),
  ]),
);
export type ProvidersUsePackVersionResultV10 = z.infer<
  typeof providersUsePackVersionResultSchemaV10
>;

/** Frozen 1.0 response; never let a new refusal arm widen it in place. */
export const providersUsePackVersionResponseSchemaV10 = lazySchema(() =>
  z.object({ result: providersUsePackVersionResultSchemaV10 }),
);

export const providersUsePackVersionResultSchema = lazySchema(() =>
  z.union([
    ...providersUsePackVersionResultSchemaV10.options,
    z.object({
      ok: z.literal(false),
      code: z.literal("macos-ineligible"),
      requiredMacos: providerMacosVersionSchema,
      runningMacos: providerMacosVersionSchema,
    }),
  ]),
);

export type ProvidersUsePackVersionResult = z.infer<
  typeof providersUsePackVersionResultSchema
>;

export const providersUsePackVersionResponseSchema = lazySchema(() =>
  z.object({
    result: providersUsePackVersionResultSchema,
  }),
);
export type ProvidersUsePackVersionResponse = z.infer<
  typeof providersUsePackVersionResponseSchema
>;

/** 1.0 peers can truthfully say only that the requested pin was not kept. */
export function projectUsePackVersionResultToV10(
  result: ProvidersUsePackVersionResult,
): ProvidersUsePackVersionResultV10 {
  return !result.ok && result.code === "macos-ineligible"
    ? { ok: false, code: "verification-failed", detail: null }
    : result;
}

/**
 * By default an unpinned pack installs the newest eligible version and
 * makes it current. A pin or disabled auto-download means notification
 * only. The host must still stop serving a copy below the security floor.
 * Unknown packs and unwritable stores throw. Neither needs a typed refusal.
 */
export const providersSetPackPolicyRequestSchema = lazySchema(() =>
  z.object({
    packId: z.string().min(1),
    autoDownload: z.boolean(),
  }),
);
export type ProvidersSetPackPolicyRequest = z.infer<
  typeof providersSetPackPolicyRequestSchema
>;

/** v1.1 adds `policy`: `{ pinnedVersion, autoDownload }`, the pin unchanged. */
export const providersSetPackPolicyRequestSchemaV11 = lazySchema(() =>
  providersSetPackPolicyRequestSchema.extend({
    policy: providersPackPolicyStatementSchema,
  }),
);
export type ProvidersSetPackPolicyRequestV11 = z.infer<
  typeof providersSetPackPolicyRequestSchemaV11
>;

export const providersSetPackPolicyResponseSchema = lazySchema(() =>
  z.object({
    // The policy as it now stands durably, echoed for the same reason
    // `usePackVersion` echoes the pin.
    autoDownload: z.boolean(),
  }),
);
export type ProvidersSetPackPolicyResponse = z.infer<
  typeof providersSetPackPolicyResponseSchema
>;

// ── Native subagents ───────────────────────────────────────────────────────
//
// For this optional method the host validates the GUI harness against its
// roster, stores the switch per provider and echoes the persisted value.
// Older hosts report `unsupported`.
export const providersSetNativeSubagentsRequestSchema = lazySchema(() =>
  z.object({
    harnessId: guiHarnessIdSchema,
    nativeSubagents: z.boolean(),
  }),
);
export type ProvidersSetNativeSubagentsRequest = z.infer<
  typeof providersSetNativeSubagentsRequestSchema
>;

export const providersSetNativeSubagentsResponseSchema = lazySchema(() =>
  z.object({
    nativeSubagents: z.boolean(),
  }),
);
export type ProvidersSetNativeSubagentsResponse = z.infer<
  typeof providersSetNativeSubagentsResponseSchema
>;

// ── Native memory ──────────────────────────────────────────────────────────
//
// As for native subagents, validate the harness against the host roster,
// store per provider and echo the saved value. Older hosts report
// `unsupported`. Refuse unenforceable settings so a false value cannot
// suggest memory is disabled when it remains active.
export const providersSetNativeMemoryRequestSchema = lazySchema(() =>
  z.object({
    harnessId: guiHarnessIdSchema,
    nativeMemory: z.boolean(),
  }),
);
export type ProvidersSetNativeMemoryRequest = z.infer<
  typeof providersSetNativeMemoryRequestSchema
>;

export const providersSetNativeMemoryResponseSchema = lazySchema(() =>
  z.object({
    nativeMemory: z.boolean(),
  }),
);
export type ProvidersSetNativeMemoryResponse = z.infer<
  typeof providersSetNativeMemoryResponseSchema
>;

export const providersClaudeAgentLaunchGetRequestSchema = lazySchema(() =>
  z.object({}),
);
export const providersClaudeAgentLaunchSetRequestSchema = lazySchema(() =>
  z.object({
    preference: z.enum(["nativeMemory", "leanSkills"]),
    value: z.boolean(),
  }),
);
export const providersClaudeAgentLaunchResponseSchema = lazySchema(() =>
  z.object({ nativeMemory: z.boolean(), leanSkills: z.boolean() }),
);
export type ProvidersClaudeAgentLaunchSetRequest = z.infer<
  typeof providersClaudeAgentLaunchSetRequestSchema
>;
export type ProvidersClaudeAgentLaunchResponse = z.infer<
  typeof providersClaudeAgentLaunchResponseSchema
>;

// ── Claude artifacts ───────────────────────────────────────────────────────
//
// These optional methods govern all Claude Code sessions on the host,
// so other providers need no list field. Hide the switch on unsupported
// hosts. `set` echoes the stored value.
export const providersClaudeArtifactsGetRequestSchema = lazySchema(() =>
  z.object({}),
);
export const providersClaudeArtifactsSetRequestSchema = lazySchema(() =>
  z.object({ allowed: z.boolean() }),
);
export const providersClaudeArtifactsResponseSchema = lazySchema(() =>
  z.object({ allowed: z.boolean() }),
);
export type ProvidersClaudeArtifactsSetRequest = z.infer<
  typeof providersClaudeArtifactsSetRequestSchema
>;
export type ProvidersClaudeArtifactsResponse = z.infer<
  typeof providersClaudeArtifactsResponseSchema
>;

// ── Hidden model providers ─────────────────────────────────────────────────
//
// Apply one ID per call to the stored picker list so concurrent toggles on
// different rows cannot overwrite each other. Echo the stored list. Refuse
// harnesses without a Model Providers tab. Older hosts report `unsupported`.
export const providersSetModelProviderHiddenRequestSchema = lazySchema(() =>
  z.object({
    harnessId: guiHarnessIdSchema,
    modelProviderId: z.string().min(1),
    hidden: z.boolean(),
  }),
);
export type ProvidersSetModelProviderHiddenRequest = z.infer<
  typeof providersSetModelProviderHiddenRequestSchema
>;

export const providersSetModelProviderHiddenResponseSchema = lazySchema(() =>
  z.object({
    hiddenModelProviders: z.array(z.string().min(1)),
  }),
);
export type ProvidersSetModelProviderHiddenResponse = z.infer<
  typeof providersSetModelProviderHiddenResponseSchema
>;

// ── On-demand pack discovery refresh ───────────────────────────────────────
//
// Run the discovery poll ahead of its jittered schedule without writing the
// store. Older hosts report `unsupported` per call with upgrade guidance.

/**
 * Poll by pack ID to avoid checking a shared head once per provider.
 */
export const providersRefreshPackDiscoveryRequestSchema = lazySchema(() =>
  z.object({
    // A managed pack id. An unknown one is a caller BUG, not a typed refusal
    // below - the host throws, exactly as the per-pack mutations do.
    packId: z.string().min(1),
  }),
);
export type ProvidersRefreshPackDiscoveryRequest = z.infer<
  typeof providersRefreshPackDiscoveryRequestSchema
>;

/**
 * `moved` means the host learned a revision, generation, floor, first
 * target or sibling pin/install change. Check `providers.list` for
 * `updateAvailable`. `unchanged` includes 304, identical revisions and
 * unpublished packs the host has never seen.
 *
 * `unreachable` (timeout, 403, 5xx or inaccessible keyring) preserves
 * knowledge and permits retry. `unusable` clears known update data until
 * a successful check because the response is stale, malformed or lacks a
 * supported generation. Avoid suggesting an immediate retry.
 */
export const providerPackRefreshOutcomeSchema = lazySchema(() =>
  z.enum(["moved", "unchanged", "unreachable", "unusable"]),
);
export type ProviderPackRefreshOutcome = z.infer<
  typeof providerPackRefreshOutcomeSchema
>;

/**
 * Match per-pack mutation results so the panel handles refusals uniformly.
 */
export const providersRefreshPackDiscoveryResultSchema = lazySchema(() =>
  z.union([
    z.object({
      ok: z.literal(true),
      outcome: providerPackRefreshOutcomeSchema,
    }),
    z.object({
      ok: z.literal(false),
      // Render typed refusals on the row. Reserve `detail` for operators.
      // `discovery-unavailable` means host discovery has yet to start or
      // failed during boot. `pack-disabled` means the scheduled poll skips
      // the pack. Staging remains accessible, but enable the provider to poll.
      // Unknown IDs throw.
      code: z.enum(["discovery-unavailable", "pack-disabled"]),
      detail: z.string().nullable(),
    }),
  ]),
);
export type ProvidersRefreshPackDiscoveryResult = z.infer<
  typeof providersRefreshPackDiscoveryResultSchema
>;

export const providersRefreshPackDiscoveryResponseSchema = lazySchema(() =>
  z.object({
    result: providersRefreshPackDiscoveryResultSchema,
  }),
);
export type ProvidersRefreshPackDiscoveryResponse = z.infer<
  typeof providersRefreshPackDiscoveryResponseSchema
>;

export function downgradeProviderAuthV20ToV10(
  auth: ProviderAuthV20,
): ProviderAuthV10 {
  switch (auth.status) {
    case "configured":
    case "unavailable":
      return { ...auth, status: "unknown" };
    case "authenticated":
      return { ...auth, status: "authenticated" };
    case "unauthenticated":
      return { ...auth, status: "unauthenticated" };
    case "unknown":
      return { ...auth, status: "unknown" };
  }
}

// Exported so `registry.ts` names the same shape instead of restating it: the
// list and mutation sources have different optional fields. These
// allow one destructure even for v2/v3 rows without profiles,
// native capabilities or registry data. The strict v1 row accepts only
// v1 IDs and keeps only `oauthArgs` and `token` in login capabilities.
// List bridges drop failed rows. Single-state bridges report unsupported.
//
// Include v8 explicitly. Its four-key login capability lacks the live
// markers and its ID set includes Reasonix, which v7 cannot represent.
export type DowngradableToV10ProviderState = (
  | ProviderCliState
  | ProviderCliStateV80
  | ProviderCliStateV70
  | ProviderCliStateV70Preimage
  | ProviderCliStateV60
  | ProviderCliStateV50
  | ProviderCliStateV40
  | ProviderCliStateV30
  | ProviderCliStateV20
  | ProviderMutationCliStateV20
  | ProviderMutationCliStateV21
) & {
  profiles?:
    | ProviderCliState["profiles"]
    | ProviderCliStateV80["profiles"]
    | ProviderCliStateV70["profiles"];
  // Accept frozen and live descriptors. Remove both before strict parsing.
  nativeCapabilities?:
    | ProviderNativeCapabilities
    | ProviderNativeCapabilitiesBeforeOpenChatPlugins
    | ProviderNativeCapabilitiesV70Preimage;
  // Accept the v7 preimage without slot versions as well as live state.
  // Neither belongs in the v1 parse.
  managedInstallState?:
    | ProviderCliState["managedInstallState"]
    | ProviderManagedInstallStateV70Preimage
    | null;
  versionVisibility?: ProviderCliState["versionVisibility"];
  advisory?: ProviderCliState["advisory"];
  cliBinaryResolved?: ProviderCliState["cliBinaryResolved"];
  // v7.0 fields, present only when the source is a live-shaped row.
  packId?: ProviderCliState["packId"];
  managedVersions?: ProviderCliState["managedVersions"];
  managedVersionsUnavailable?: ProviderCliState["managedVersionsUnavailable"];
  nextRunBinary?: ProviderCliState["nextRunBinary"];
  // (v9.1) the auto-mode judge. Optional here for the same reason as the rest:
  // a caller may hold a row from any released line, and only a 9.1 row has it.
  autoJudge?: ProviderCliState["autoJudge"];
  // (v10.2) list-only host facts, absent from every earlier released carrier.
  macosRequirement?: ProviderCliState["macosRequirement"];
  // (v10.5) per-provider native subagent setting, absent from earlier rows.
  nativeSubagents?: ProviderCliState["nativeSubagents"];
  // (v10.6) OpenCode's per-line managed packs, absent from earlier rows.
  managedLines?: ProviderCliState["managedLines"];
  // (v10.7) whether existing chats follow the selection, absent from earlier rows.
  chatsFollow?: ProviderCliState["chatsFollow"];
  // (v10.8) the per-provider native-memory switch and whether this host can
  // enforce it, absent from earlier rows.
  nativeMemory?: ProviderCliState["nativeMemory"];
  nativeMemorySupported?: ProviderCliState["nativeMemorySupported"];
  // (v10.10) the model providers hidden from Traycer's pickers, absent from
  // earlier rows.
  hiddenModelProviders?: ProviderCliState["hiddenModelProviders"];
  // (v10.17) which Antigravity table the row projects, absent from earlier rows.
  antigravityCliPicker?: ProviderCliState["antigravityCliPicker"];
  // (v10.18) the observed Antigravity CLI, absent from earlier rows.
  antigravityCli?: ProviderCliState["antigravityCli"];
  // (v10.21) per-field source provenance, absent from earlier rows.
  provenance?: ProviderCliState["provenance"];
  // List-only fields with no representation on v1.0.
  usageReporting?: boolean;
  localSignIn?: ProviderLocalSignIn;
  // Name v7/v8's four-key capability explicitly even though it satisfies
  // v1 structurally. Earlier snapshots, including @2.1 mutation echoes,
  // also satisfy the v1 arm.
  loginCapability:
    | ProviderLoginCapability
    | ProviderLoginCapabilityV70
    | ProviderLoginCapabilityV10
    | null;
};

export function downgradeProviderCliStateToV10(
  state: DowngradableToV10ProviderState,
): ProviderCliStateV10 | null {
  // Strip every post-v1 key before strict parsing. One unexpected field
  // rejects the whole row and can silently empty the caller's list. Removing
  // `profiles` also keeps email and label off a wire without profile support.
  const {
    availabilityPending: _availabilityPending,
    profiles: _profiles,
    nativeCapabilities: _nativeCapabilities,
    managedInstallState: _managedInstallState,
    versionVisibility: _versionVisibility,
    advisory: _advisory,
    cliBinaryResolved: _cliBinaryResolved,
    packId: _packId,
    managedVersions: _managedVersions,
    managedVersionsUnavailable: _managedVersionsUnavailable,
    nextRunBinary: _nextRunBinary,
    // Even optional fields must be dropped. `autoJudge` can be absent until
    // configured. Keep the derived key-set check in
    // `provider-schemas-v70-pins.test.ts` and extend this destructure.
    autoJudge: _autoJudge,
    macosRequirement: _macosRequirement,
    nativeSubagents: _nativeSubagents,
    managedLines: _managedLines,
    chatsFollow: _chatsFollow,
    nativeMemory: _nativeMemory,
    nativeMemorySupported: _nativeMemorySupported,
    hiddenModelProviders: _hiddenModelProviders,
    antigravityCliPicker: _antigravityCliPicker,
    antigravityCli: _antigravityCli,
    provenance: _provenance,
    usageReporting: _usageReporting,
    localSignIn: _localSignIn,
    ...rest
  } = state;
  const parsed = providerCliStateSchemaV10.safeParse({
    ...rest,
    auth: downgradeProviderAuthV20ToV10(state.auth),
  });
  return parsed.success ? parsed.data : null;
}

/**
 * Use one rule for all list downgrades here. Before parsing each row,
 * {@link projectOntoFrozenLine} removes unsupported nested array members
 * so catches preserve the surrounding object. Unknown scalar provider IDs
 * still reject the whole row.
 */
function projectRowsOntoFrozenLine<T extends z.ZodType>(
  frozen: T,
  states: readonly unknown[],
): z.infer<T>[] {
  return states.flatMap((state) => {
    const parsed = frozen.safeParse(projectOntoFrozenLine(frozen, state));
    return parsed.success ? [parsed.data] : [];
  });
}

/**
 * Project the envelope too. Row projection misses `native`, where an
 * uncaught enum can reject the entire response. Only a narrower frozen
 * enum can exclude values already accepted by the head.
 *
 * On v7, dropping array entries can handle server status and status source
 * in lists, tool deny sources on both server arms and skill sources.
 * Single-server status and status source and the error arm's scalar code
 * need a separate fallback or bridge mapping.
 */
export function parseProvidersListResponseForFrozenLine<T extends z.ZodType>(
  frozen: T,
  response: unknown,
): z.infer<T> {
  return frozen.parse(projectOntoFrozenLine(frozen, response));
}

// List@2.0 strips unmodeled keys including `nativeCapabilities` and drops
// Amp and newer IDs. Use `downgradeProviderCliStateToMutationV20` for the
// Amp-inclusive mutation echo.
export function downgradeProviderCliStateListToV20(
  states: readonly unknown[],
): ProviderCliStateV20[] {
  return projectRowsOntoFrozenLine(providerCliStateSchemaV20, states);
}

// v3 excludes Devin, Pi and later IDs. Reparsing strips native capabilities
// and keeps profile emails and labels off the pre-profile wire.
export function downgradeProviderCliStateListToV30(
  states: readonly unknown[],
): ProviderCliStateV30[] {
  return projectRowsOntoFrozenLine(providerCliStateSchemaV30, states);
}

// Downgrades latest state to frozen list@2.0 (drops Amp/Devin/Pi + nativeCapabilities).
export function downgradeProviderCliStateToV20(
  state: ProviderCliState | ProviderCliStateV30,
): ProviderCliStateV20 | null {
  const parsed = providerCliStateSchemaV20.safeParse(state);
  return parsed.success ? parsed.data : null;
}

/**
 * Downgrades latest state to tag-exact mutation@2.0 (amp-inclusive, no
 * nativeCapabilities). Used by state-returning mutation 2.1→2.0 bridges.
 */
export function downgradeProviderCliStateToMutationV20(
  state: ProviderCliState | ProviderCliStateV30 | ProviderMutationCliStateV21,
): ProviderMutationCliStateV20 {
  // Keep the object non-strict so parsing strips unmodeled keys such as
  // `nativeCapabilities` and `profiles` without rejecting the echo.
  return providerMutationCliStateSchemaV20.parse(state);
}

// v4 clients cannot decode Hermes, omp or later IDs.
export function downgradeProviderCliStateListToV40(
  states: readonly unknown[],
): ProviderCliStateV40[] {
  return projectRowsOntoFrozenLine(providerCliStateSchemaV40, states);
}

/**
 * v5 clients cannot decode omp or later IDs.
 */
export function downgradeProviderCliStateListToV50(
  states: readonly unknown[],
): ProviderCliStateV50[] {
  return projectRowsOntoFrozenLine(providerCliStateSchemaV50, states);
}

/**
 * First pass of `providersListUpgradeV6ToV7`. Use the frozen preimage's
 * default because v6 advertised no native capabilities. The caller adds
 * version management after this pass. A live default could change the hop.
 */
export function upgradeProviderCliStateToV70Preimage(
  state:
    | ProviderCliStateV20
    | ProviderCliStateV30
    | ProviderMutationCliStateV20,
): ProviderCliStateV70Preimage {
  return providerCliStateSchemaV70Preimage.parse({
    ...state,
    nativeCapabilities: DEFAULT_PROVIDER_NATIVE_CAPABILITIES_V70_PREIMAGE,
  });
}

export function upgradeProviderCliStateListToV70Preimage(
  states: readonly (
    | ProviderCliStateV20
    | ProviderCliStateV30
    | ProviderMutationCliStateV20
  )[],
): ProviderCliStateV70Preimage[] {
  return states.map(upgradeProviderCliStateToV70Preimage);
}

/**
 * v7.0 clients cannot render disabled profiles safely. Omit those rows, then
 * reparse through the frozen v7.0 profile shape to strip `enabled` from the
 * remaining rows without disturbing the rest of the catalog.
 */
function parseProviderStateWithEnabledProfiles(state: unknown) {
  const current = providerCliStateSchema
    .extend({ providerId: z.string() })
    .safeParse(state);
  if (!current.success) return null;
  return {
    ...current.data,
    profiles: current.data.profiles.filter(isProfileEnabled),
  };
}

export function downgradeProviderCliStateListToV70(
  states: readonly unknown[],
): ProviderCliStateV70[] {
  // Filter disabled profiles before projection. v7 cannot render them safely,
  // even though their remaining fields would parse.
  const enabledProfilesOnly = states.flatMap((state) => {
    const current = parseProviderStateWithEnabledProfiles(state);
    return current === null ? [] : [current];
  });
  return projectRowsOntoFrozenLine(
    providerCliStateSchemaV70,
    enabledProfilesOnly,
  );
}

/**
 * v8 drops Antigravity and newer IDs and strips profile `apiKey` on parse.
 * It supports `profiles[].enabled`, so retain disabled profiles.
 */
export function downgradeProviderCliStateListToV80(
  states: readonly unknown[],
): ProviderCliStateV80[] {
  return projectRowsOntoFrozenLine(providerCliStateSchemaV80, states);
}

/**
 * Resets Antigravity's `nativeCapabilities` to the pre-10.16 default
 * (`["general", "env", "usage"]`, `mcp/plugins/skills: null`) so peers below
 * `providers.list@10.16` never render accountless MCP/Plugins/Skills tabs that
 * cannot pass an explicit `account` selector.
 */
export function stripAntigravityNativeCapabilitiesForPreV1016<
  T extends {
    readonly providerId: unknown;
    readonly nativeCapabilities?: unknown;
  },
>(state: T): T {
  if (state.providerId !== "antigravity") return state;
  return {
    ...state,
    nativeCapabilities: DEFAULT_PROVIDER_NATIVE_CAPABILITIES,
  };
}

/**
 * Drop the providers major 9 cannot spell for an already-shipped major-9
 * client, and keep Antigravity's pre-10.16 tab set.
 */
export function downgradeProviderCliStateListToV92(
  states: readonly unknown[],
): ProviderCliStateV92[] {
  const projected = states.map((row) =>
    row !== null && typeof row === "object" && "providerId" in row
      ? stripAntigravityNativeCapabilitiesForPreV1016(row)
      : row,
  );
  return projectRowsOntoFrozenLine(providerCliStateSchemaV92, projected);
}

/**
 * v6 drops Hugging Face and later IDs and strips pack registry fields.
 */
export function downgradeProviderCliStateListToV60(
  states: readonly unknown[],
): ProviderCliStateV60[] {
  return projectRowsOntoFrozenLine(providerCliStateSchemaV60, states);
}

// Upgrades a v1.0 state to the frozen v2.0 shape - used only by
// `providers.list`'s v1.0 -> v2.0 bridge, whose response is pinned to
// `providerCliStateSchemaV20` (narrower `providerId`, no `profiles`). Every
// other provider.* mutation's v1.0 -> v2.0 bridge upgrades to the frozen
// major-2 mutation shape instead - see
// `upgradeProviderCliStateV10ToMutationV20` below.
export function upgradeProviderCliStateV10ToV20(
  state: ProviderCliStateV10,
): ProviderCliStateV20 {
  return providerCliStateSchemaV20.parse({
    ...state,
    availabilityPending: false,
  });
}

/**
 * Upgrade a tag-exact mutation@2.0 state (amp-inclusive) to latest by attaching
 * the default descriptor.
 */
export function upgradeProviderMutationCliStateV20ToLatest(
  state: ProviderMutationCliStateV20,
): ProviderCliState {
  return providerCliStateSchema.parse({
    ...state,
    nativeCapabilities: DEFAULT_PROVIDER_NATIVE_CAPABILITIES,
  });
}

// Use the fixed `V70Preimage` helpers before the v6 → v7 version manager
// fill. The `ToLatest` helpers track the live schema and would change that
// historical hop.

/** Upgrade frozen list@2.0 / v3.0 state to latest by attaching the default descriptor. */
export function upgradeProviderCliStateToLatest(
  state:
    | ProviderCliStateV20
    | ProviderCliStateV30
    | ProviderMutationCliStateV20,
): ProviderCliState {
  return providerCliStateSchema.parse({
    ...state,
    nativeCapabilities: DEFAULT_PROVIDER_NATIVE_CAPABILITIES,
  });
}

export function upgradeProviderCliStateListToLatest(
  states: readonly (
    | ProviderCliStateV20
    | ProviderCliStateV30
    | ProviderMutationCliStateV20
  )[],
): ProviderCliState[] {
  return states.map(upgradeProviderCliStateToLatest);
}

// Upgrades a v1.0 state to the frozen major-2 mutation-response shape - used
// by every provider.* state-echo mutation's v1.0 -> v2.0 bridge
// (setSelection, addCustomPath, setEnabled, ...). Like the v1.0 host itself,
// the frozen 2.0 shape predates `profiles`; each method's 2.0 -> 2.1 upgrade
// fills `profiles: []` for the caller's canonical.
export function upgradeProviderCliStateV10ToMutationV20(
  state: ProviderCliStateV10,
): ProviderMutationCliStateV20 {
  return providerMutationCliStateSchemaV20.parse({
    ...state,
    availabilityPending: false,
  });
}
