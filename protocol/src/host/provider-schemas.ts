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
  modelProviderAuthActionSchema,
  modelProviderAuthCancelContextSchema,
  modelProviderAuthPollContextSchema,
  modelProviderAuthResultSchema,
  modelProvidersListResultSchema,
  nativeAuthActionSchema,
  nativeAuthPollContextSchema,
  nativeAuthResultSchema,
  nativeListQuerySchemaV1016,
  nativeListResultSchemaV1016,
  nativeMutationResultSchemaV15,
  nativeMutationSchemaV12,
  nativeMutationSchemaV15,
  providerNativeAccountSelectorSchema,
  providerNativeCapabilitiesSchema,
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
 * Frozen provider id set as shipped in protocol v4.0 (with Devin/Pi, before
 * Hermes/omp). Used only by the frozen v4.0 `providers.list` response so an
 * already-shipped v4.0 client never receives post-v4.0 providers; the v5.0
 * line adds them with a v5→v4 (and v5→v3 / v5→v2 / v5→v1) downgrade bridge.
 * Do not add new providers here - extend the latest `providerIdSchema` and
 * use the existing bridges instead.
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
 * This line IS released - `cli-v1.1.9` (tagged 2026-07-29) shipped v6.0, so it
 * is frozen for the same reason v5.0 is: a client in the field strict-decodes
 * exactly these ids. A new provider opens v7.0 rather than growing this enum.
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
 *
 * Pinned before the line shipped, unlike every enum above it. v8.0 now owns
 * live catalog growth without changing what a v7.0 peer can serialize.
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
 * v8.0's docblock above says v8.0 "owns live catalog growth". That was true
 * only while v8.0 was UNRELEASED: 1.3.0 was cut from a branch that predates
 * Antigravity, so the tag froze v8.0 at these twenty ids while `main` had
 * already widened the live enum underneath it. v9.0 now owns live growth, and
 * a v9->v8 bridge drops post-v8.0 ids for the peers that shipped with them.
 *
 * Do NOT add new providers here - extend the latest `providerIdSchema` and use
 * the existing version bridges instead.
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
 * Hand-written, not `providerIdSchema` by reference, for the reason the whole
 * freeze discipline exists - and here that is not theoretical. Both lines are
 * RELEASED (the published host `host-v1.3.2-staging.39.g3a73077` advertises
 * canonical 9.1), and until this pin they reached the LIVE enum, so the next
 * `/add-harness` would have added a twenty-second id to two shipped lines
 * without anything objecting. That is the same defect the login-capability
 * markers caused, one leaf over.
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
 * `unrepairable` is the one member that is not a failure to retry, and it is
 * the only reason that changes what the surface may OFFER rather than only
 * what it says. It means the local copy was digest-verified against a signed
 * artifact and only then found defective - a schema-invalid `pack.json`, or an
 * envelope whose manifest does not cover the tree. Re-downloading fetches the
 * byte-identical blob and fails in exactly the same place, fleet-wide, so the
 * host records the cell as terminal and refuses further installs for it. It
 * always travels with `retryAtMs: null`, and a renderer must not draw a retry
 * affordance for it: the click cannot do anything, now or later. Every other
 * reason is a genuine "try again"; this one is "this build is broken, and a
 * new one has to be published".
 *
 * `live-owner-stalled` is the opposite pole and belongs to the same story: a
 * SIBLING PROCESS on this machine holds the pack's download lease and its
 * progress token stopped advancing, so this host gave up waiting behind it
 * (bounded on the owner's lack of progress, not on elapsed time - a sibling
 * legitimately pulling a multi-gigabyte pack outlasts any fixed cap). Fully
 * retryable, with a real `retryAtMs`. It is deliberately NOT `network`, because
 * nothing about the registry failed and telling the user to check their
 * connection would send them after the wrong thing; and it is deliberately not
 * `unknown`, because `unknown` means the host could not classify the failure at
 * all, and this one is classified precisely - the host detected it on purpose
 * and has a typed error for it.
 *
 * `trust-unavailable` is the third pole, and the only reason that is not about
 * a PACK at all - it is about the host. The registry keyring could not be
 * verified this process (fetch failed, no cached copy), so there is no install
 * machinery to schedule anything with. It exists because `null` was carrying
 * three different facts at once: "this host has no managed packs by design",
 * "this build has no trust root baked yet" and "this host expected to serve
 * managed packs and currently cannot". The first two are intended states the
 * renderer must keep falling back on; the third is an outage, and reporting it
 * as `null` made a host that could not serve a provider look identical to one
 * that was never asked to - the provider silently vanished from the picker and
 * a reached turn fell through to generic "install it yourself" copy.
 *
 * It is RETRYABLE in the sense that the condition clears on its own (the host
 * re-attempts the keyring on the next kick), but a user-facing retry button is
 * the wrong affordance: the click cannot move it and `providers.ensurePack`
 * refuses on a host in this state. Its copy names reconnecting or restarting,
 * never "retry". It always travels with `retryAtMs: null`.
 *
 * `local-storage-mismatch` is the third non-retryable member, and the only one
 * that is a claim about the USER'S MACHINE. The host stored an archive that
 * passed its declared size and signed digest, read it back, and got different
 * bytes - twice for the same digest, the second time against an independently
 * re-fetched copy. It is deliberately separate from `verification`, which says
 * the registry's signed material failed its cryptography and sends the user to
 * complain about Traycer's publishing, and from `unrepairable`, which says a
 * published build is defective for everyone. Reported as either of those, the
 * one machine with failing storage looks like a fleet incident and the user is
 * pointed at something they cannot fix.
 *
 * Automatic refetch STOPS at this reason, which is what it is for: the failure
 * is deterministic on this device and the loop it replaces was an unbounded
 * multi-gigabyte download every backoff interval, forever. `retryAtMs` is null
 * because no attempt is scheduled, and a retry button would be
 * offered-then-failed.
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
 * The `error` arm and the nullable percent were ADDITIVE ON THE THEN-UNRELEASED
 * 6.0 LINE. No released tag through 1.1.8 shipped `providers.list@6.0`, which
 * is what made growing this union legal AT THE TIME. It no longer is:
 * `released-baseline-surface.json` carries `providers.list` at canonical 8.0
 * with every major from 1 through 8 installed, so 6.0 is frozen like the rest
 * and a further arm opens a new major.
 * the released 5.0 and earlier lines are frozen and their downgrade bridges
 * strip the field wholesale. Accepted, stated plainly: a client old enough to
 * negotiate 6.0 but predating the `error` arm normalizes it to `null` through
 * `managedInstallState`'s `.catch(null)` and renders the plain `available`
 * fallback - post-T7 that is a silently-unavailable row with no message.
 */
export const providerManagedInstallStateSchema = lazySchema(() =>
  z.discriminatedUnion("status", [
    // `absent` deliberately carries NO `version`. The other three arms gained
    // one on the v7.0 line (the main table labels the row "Installing v1.18.11
    // · 42%", which needs the version the slot refers to), but `absent` means
    // no managed copy exists, so a version there could only ever be null - a
    // field with one legal value forever informs nothing. "Which version WOULD
    // be installed" is a different question and it is answered properly by
    // `managedVersions.available[]`, whose rows carry `recommended` / `current`
    // per version. Do not add a fourth copy of that answer here.
    z.object({ status: z.literal("absent") }),
    z.object({
      status: z.literal("downloading"),
      // NULL IS A REAL STATE, NOT DEFENSIVE TYPING, and it is specifically NOT
      // an error: when a live SIBLING HOST sharing this machine's pack store
      // owns the transfer, this host can see a fetch is in progress but has no
      // access to the owner's byte counter. The honest report is "downloading,
      // percent unknown" and the honest render is an indeterminate bar. A
      // renderer that treats a null percent - or the sibling-owned case
      // generally - as a failure tells the user a download broke while it is
      // actively progressing on the same machine. The failure mode for a
      // sibling that STOPS progressing is a different thing entirely and has
      // its own reason (`live-owner-stalled` on the error arm).
      percent: z.number().min(0).max(100).nullable(),
      // Ships with v7.0; the v7->v6 bridge strips it. Nullable because a host
      // can be waiting behind a sibling's lease before it has resolved which
      // version that sibling is fetching.
      //
      // `.catch(null).optional()` for the same reason the base shape's
      // `managedInstallState` itself is optional, stated in its comment: the
      // key stays omittable in a TS object literal so host construction sites
      // that predate the population work do not have to be touched to satisfy
      // the type, while a PRESENT-but-unrecognized value still normalizes
      // instead of throwing. The wire-assembly ticket populates it; until then
      // these arms read `undefined`, which consumers treat as "version not
      // reported" exactly like `null`.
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
      // Epoch ms the host will accept an automatic retry again, or null when
      // the failure carries no backoff. Null is NOT one condition: read it
      // together with `reason`. For every reason but `unrepairable` it means
      // nothing is scheduled and a user-initiated `providers.ensurePack` is
      // the way forward; for `unrepairable` it means there is no way forward
      // at all and `ensurePack` is a guaranteed no-op.
      //
      // Constrained like `percent` above rather than left a bare `z.number()`:
      // an epoch-ms instant is a non-negative integer, and a fractional or
      // negative one is a producer bug, not a countdown. Because the FIELD
      // carries `.catch(null)`, a violation degrades to "no retry scheduled"
      // instead of throwing the whole `providers.list` away.
      retryAtMs: z.number().int().nonnegative().nullable(),
    }),
  ]),
);
export type ProviderManagedInstallState = z.infer<
  typeof providerManagedInstallStateSchema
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
 * Why the version manager cannot be offered for a pack that HAS one.
 *
 * A null `managedVersions` used to be the whole story, and the panel simply
 * disappeared. That is indistinguishable from "this build has no version
 * manager" and left a user staring at a settings tab with nothing to act on
 * and nothing to read - the reported bug.
 *
 * The members are the host's real outcomes, taken from `RegistryKeyringState`
 * (`loaded | unconfigured | unavailable | unattempted`) plus the one gate that
 * is not a trust state, NOT from a guessed error table. Note that only
 * `unavailable` ever produced any user-visible signal before this; the other
 * two silent states are what a dev build actually hits.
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
 * blocking version probes. It exists so the client stops INFERRING the answer:
 * the old client-side guess ("Running from PATH · installing managed copy")
 * was wrong for closure-coupled packs, which refuse a mismatched PATH copy at
 * execute time and silently serve the bundled inline build instead.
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
 * Phase-2 (live update lane) advisory vocabulary. Ships now as a DORMANT
 * field only - no Phase-1 host ever populates it, always `null` until the
 * Phase-2 live reader lands. Structurally present so that later work can
 * start populating it without another protocol bump. `stale-channel` /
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
     * A declarative marker rather than something the client derives, and that is
     * the whole point of putting it on the wire. The GUI's
     * `providerLoginIsRemoteSafe` read `oauthArgs.includes("--device-auth")` -
     * a fact about Codex's COMMAND LINE that happened to coincide with a fact
     * about its flow. Kimi runs a device-code flow and has no such flag, so the
     * sniff refused a provider that was always remote-safe, and inventing the
     * flag to satisfy the sniff would break the spawn. The host owns the
     * per-provider fact; the gate runs in the CLIENT and cannot see a host-side
     * table, so the fact has to travel here.
     *
     * Deliberately NOT folded into `codePaste`, which `providerLoginIsRemoteSafe`
     * already treats as sufficient - declaring that instead would need no schema
     * change at all and is the wrong field: `codePaste` also flips
     * `usesPipedStdin` in the login runner, swaps the flat deadline for the
     * rolling code-paste one, and renders a paste form a polling device-code flow
     * can never consume. The cheap-looking reuse buys a broken form.
     *
     * Shape carries no fields today - existence alone is the signal - but stays
     * an object for the same reason `codePaste` and `terminalLogin` do.
     *
     * `.catch(null)` hardens a present-but-unrecognized value. Absence is ruled
     * out by construction on the current `providers.list` line (`10.18+`).
     *
     * So absence is ruled out by CONSTRUCTION rather than by validation, and the
     * difference matters: a same-version pairing takes the transport fast path
     * and returns the payload by cast, so `.catch(null)` never runs at all on
     * a same-version leg. A reader is therefore right to fail CLOSED on an
     * absent marker instead of assuming it cannot arrive; what it must not do is
     * read absence as a meaningful value. `Boolean(...)` in
     * `providerLoginIsRemoteSafe` is the sanctioned spelling for exactly that,
     * and `!== null` is the one to avoid - it reports an absent key as
     * remote-safe, which is the fail-OPEN direction.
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
     * It replaces `userCode !== null` as the proxy for this, and that proxy was
     * measured wrong. Its premise was "device-auth children do not open a
     * browser, so the GUI must" - true of Codex and Grok, whose printed URL the
     * GUI is expected to open (see `provider-login-runner.ts`'s module
     * docblock), and FALSE of Kimi, which runs a device-code flow AND opens the
     * browser itself. So the moment `DEVICE_AUTH_LOGIN_MODE` gave Kimi a
     * non-null `userCode`, every local Kimi sign-in opened a second consent tab.
     * Three independent facts hid behind that one proxy - the flow yields a
     * scrapable code, the flow needs no loopback (`remoteSafe`), and the child
     * opens its own browser - and this is the third.
     *
     * POLARITY IS DELIBERATE, and it is the fail-safe direction. `null` means
     * "not known to open its own browser", NOT "known not to". An unsourced
     * `null` costs a second tab at worst; a key spelled the other way round
     * ("the GUI must open") would strand a user with no tab at all whenever a
     * row was left unfilled. Read `null` as the absence of a claim.
     *
     * Two classes of row therefore carry `null` for reasons that are NOT a
     * statement about the CLI, and a reader must not invert them into one:
     *
     *   - a provider whose `terminalLogin` is non-null, or whose `oauthArgs` is
     *     null: `startProviderLogin` refuses or never starts it, so no waiting
     *     step ever renders and nothing can observe the value. Declaring a
     *     marker no product path can read would be unfalsifiable - the same
     *     reason `claude-code` carries no `remoteSafe` behind `codePaste`'s
     *     short-circuit. Where such a row has a MEASURED value anyway (Amp opens
     *     its own browser, shim-caught), the fact is recorded in a comment on
     *     that row rather than declared here.
     *   - a provider whose child genuinely prints a URL for the GUI to open.
     *     That is the honest `null` and the one the key exists to serve.
     *
     * Independent of `remoteSafe`, and the overlap is the informative part:
     * Kimi is the only provider that is both, which is exactly why one marker
     * could never have carried both facts.
     *
     * Shape and `.catch(null)` follow `remoteSafe` above; present on every
     * current `providers.list` line (`10.18+`).
     */
    selfOpensBrowser: z.object({}).nullable().catch(null),
  }),
);
export type ProviderLoginCapability = z.infer<
  typeof providerLoginCapabilitySchema
>;

/**
 * Frozen pre-code-paste snapshot of `providerLoginCapabilitySchema`, as it
 * shipped in host-v1.0.0 (`oauthArgs` + `token` only) - a hand-copy, NOT
 * derived via `.omit()` from the live schema, same invariant as
 * `providerCliStateBaseShapeV20`'s own comment below. Referenced by the
 * frozen `providerCliStateBaseShapeV10` / `V20` / `V30` base shapes in place
 * of the live schema, so those already-released wire shapes don't silently
 * inherit `codePaste` (or any future capability field) the moment the live
 * schema grows one - `loginCapability` predates per-field freezing
 * discipline (it was part of the original v1.0 base shape, not added and
 * frozen alongside a version bump like `profiles` was), so this snapshot
 * retrofits that guarantee.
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
 * Frozen post-code-paste snapshot of `providerLoginCapabilitySchema`, as it
 * shipped on the v4.0 line (host-v1.1.7): `oauthArgs` + `token` + `codePaste`.
 * Same hand-copy discipline as `providerLoginCapabilitySchemaV10` above - NOT
 * derived from the live schema.
 *
 * `providerCliStateBaseShapeV40` points here rather than at the live
 * capability, which pins four already-released wire shapes at once: the v4.0,
 * v5.0 and v6.0 `providers.list` lines and the @2.1 mutation state echo. Before
 * this pin, the base shape spread the LIVE capability, so a field added to the
 * capability leaked onto all four - the same defect the `V10` snapshot fixed
 * for the older lines and the same one that pinning the base shape itself
 * fixed for `profiles`/registry fields. `terminalLogin` is the concrete case
 * this guards against: it is a v7.0 field, and a v6.0 client that negotiated
 * before it existed must not decode it.
 *
 * Do not add fields here. Extend the live `providerLoginCapabilitySchema` and
 * let the v6->v7 upgrade bridge fill the new field for old hosts.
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
    // hosts that predate this field omit it. Landed inside v8.0 while that line
    // was the unreleased live head opened by profile eligibility; the baseline
    // now carries `providers.list` at canonical 8.0, so it is the released head
    // and the next field here opens v9.0 rather than widening this one.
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

/**
 * Read projection: a future row is one disabled, explained row, never a lost
 * inventory.
 *
 * The 10.11+ keys live only here, so mutation echoes and released lines never carry them; each
 * falls back at its own field.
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
 * there is exactly one ambient identity per provider. It rides the same
 * `@2.1` minor as the other actions because
 * `@2.1` was still unreleased WHEN THIS LANDED (the released surface was then
 * `@2.0`) - versions exist to protect released peers, so an unreleased minor
 * widens in place instead of minting `@2.2`. That window has since closed:
 * `released-baseline-surface.json` now carries this family at canonical
 * `@2.1`, so the line is frozen and the next field here costs `@2.2`.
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

/**
 * Enablement is a plain STICKY BOOLEAN on every wire: `enabled` below is the
 * whole story, and the only thing that changes it is the user's toggle
 * (`providers.setEnabled`). An earlier revision of this line carried a
 * tri-state `enablementMode` ("auto" derived enablement from passive
 * detection) plus an `enablementSource` explanation; both were removed before
 * either shipped, because a provider that silently flips itself on or off
 * mid-session is the behaviour we are deliberately not shipping. The host
 * still probes passively, but only to SEED a boolean once and to answer
 * "is this account signed out" (`authStatus` on the GUI harness row) - never
 * to re-derive `enabled`.
 */

const providerCliStateBaseShape = {
  // List-only, first published by providers.list@10.2. Older hosts omit it;
  // malformed future values degrade quietly without dropping the provider.
  macosRequirement: lazySchema(() =>
    providerMacosRequirementSchema.nullable().catch(null).optional(),
  ),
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
  //
  // `.optional()`, NOT `.default("traycer")` / `.catch(...)` - and the choice
  // is load-bearing in two directions. On the wire it is the `authStatus`
  // shape: a host too old to know about auto mode omits the key, and absent
  // stays distinguishable from a real verdict. In the TYPE it is what keeps
  // this field off every construction site: a defaulted field is required on
  // OUTPUT, so it would have forced a fill into every `ProviderCliState`
  // fixture in the renderer, which is the churn `nativeAutoJudge` caused on
  // the harness row. Readers spell the fallback themselves
  // (`state.autoJudge ?? "traycer"`), matching the documented default.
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
  // Install lifecycle of this provider's managed (registry-backed) binary
  // pack - see `providerManagedInstallStateSchema`. Null/undefined for a host
  // that predates the provider pack registry, or (during the staged bundled
  // -> managed rollout) for a provider T7 has not yet cut over; the renderer
  // falls back to the existing `available` flag on the bundled candidate in
  // both cases. `.optional()` keeps the key itself omittable in a TS object
  // literal - host-side construction sites that predate this ticket (and
  // T4's population work) don't need to be touched just to satisfy the type -
  // while `.catch(null)` still normalizes a PRESENT-but-unrecognized value
  // (an older client reading a newer host's shape) to null rather than
  // throwing. Total decoder: every input either parses, defaults to null, or
  // is simply absent - never a hard failure.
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
  // Phase-2 (live update lane) advisory - see `providerAdvisorySchema`. Lands
  // now as a dormant field: no Phase-1 host ever populates it, always
  // null/undefined. See `managedInstallState` above for why it's `.optional()`.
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
  // These three ride `providers.list@7.0` and up. They arrived on an unreleased
  // v8.0 that the release collapsed into v7.0. They are ABSENT from v6.0 and
  // below because `providerCliStateSchemaV60` is a plain `z.object` whose key
  // set does not model them, so the v7->v6 reparse drops them the way every
  // older bridge drops the keys its target never modelled.
  //
  // v7.0 and v7.1 no longer bind this shape: their hand-frozen pins sit below.
  // Growing THIS shape grows the v8.0 wire. The deep
  // `z.toJSONSchema` snapshot in `__tests__/__fixtures__/frozen-catalog-lines.ts`
  // pins both lines and turns red in a plain `bun run test` either way - when
  // it does, freeze the line that stopped being head, do not regenerate over
  // it.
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

// Frozen protocol-v2.0 base shape (before `profiles`) - a hand-copy of
// `providerCliStateBaseShape` as it stood before profiles[] was added, NOT
// derived via `.extend()`/`.omit()` from the live shape. That distinction
// matters: a plain (non-strict) `z.object` built from this frozen shape
// silently DROPS an unmodeled `profiles` key during parsing, so the v3.0->v2.0
// downgrade (`downgradeProviderCliStateListToV20` below) actually strips
// profile identity (email, label) from the wire for v2.0 callers instead of
// passively inheriting whatever the live shape grows next. Do not add
// `profiles` (or any future field) here - extend the live
// `providerCliStateBaseShape` instead and let the v3 bridge decide whether it
// needs stripping too.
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
 * Live `providers.list` row (line starts at 10.18). Mutation echoes use their
 * own frozen shape.
 */
export const providerCliStateSchema = lazySchema(() =>
  z.object({
    providerId: providerIdSchema,
    ...providerCliStateBaseShape,
    auth: PROVIDER_AUTH_SCHEMA_V20,
    nativeCapabilities: providerNativeCapabilitiesSchema.catch(
      DEFAULT_PROVIDER_NATIVE_CAPABILITIES,
    ),
    apiKey: providerApiKeyStateSchema.extend({
      recordEnvironmentId: z.string().min(1).nullable().optional(),
    }),
    // True when this row projects Antigravity's `agy` CLI picker table
    // (`antigravity-cli` pack, PATH `agy`, custom `agy` paths) rather than the
    // legacy `agy_acp_server` table (`false`, e.g. on a team computer even when
    // `packId` is `null`); absent on every other provider row.
    antigravityCliPicker: z.boolean().optional(),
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
export type ProviderCliState = z.infer<typeof providerCliStateSchema>;

/**
 * `providers.list@10.18..10.19` request (optional per-account targeting on the
 * `native` query arms).
 */
export const providersListRequestSchemaV1016 = lazySchema(() =>
  z.object({
    forceAuthRefresh: z.boolean().optional(),
    native: nativeListQuerySchemaV1016.nullable().default(null),
  }),
);
export type ProvidersListRequest = z.infer<
  typeof providersListRequestSchemaV1016
>;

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
 * Frozen `providers.list@10.18` response (line starts at 10.18, before 10.19
 * reported local material revisions).
 */
export const providersListResponseSchemaV1018Preimage = lazySchema(() =>
  z.object({
    providers: z.array(
      providerCliStateSchema.extend({
        usageReporting: z.boolean().optional(),
        profiles: z.array(providerProfileProjectionSchema).catch([]),
      }),
    ),
    native: nativeListResultSchemaV1016.nullable().default(null),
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
    removedProfiles: z
      .array(
        z.object({
          providerId: z.string().min(1),
          profileId: z.string().min(1),
          aliases: z.array(z.string().min(1)),
        }),
      )
      .optional(),
    offersSignIns: z.boolean().optional(),
    profileRecordsEnvironmentId: z.string().min(1).optional(),
    environmentItems: providersListEnvironmentItemsSchema.optional(),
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

export const providersListResponseSchema = lazySchema(() =>
  providersListResponseSchemaV1019Preimage.extend({
    providers: z.array(
      providersListResponseSchemaV1019Preimage.shape.providers.element.extend({
        localSignIn: providerLocalSignInSchema.optional(),
      }),
    ),
  }),
);
export type ProvidersListResponse = z.infer<typeof providersListResponseSchema>;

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

// ── Frozen protocol-v4.0 provider state + list response (with Devin/Pi, ────
// before Hermes/omp). `providers.list` always returns every provider; v4.0
// shipped (host-v1.1.7) with Devin/Pi, `profiles[]`, and the code-paste-
// capable login capability. The v5.0 line adds Hermes and omp, and the v5→v4
// (and v5→v3 / v5→v2 / v5→v1) downgrade bridges filter them for older
// callers. Do not add new providers or fields here - use the existing v5
// bridge.
//
// Built as a hand-frozen snapshot of the base shape as actually released on
// the v4.0 line, with the frozen v4.0 provider-id enum - NOT derived via
// `.extend()` from the live schema, so future live-only fields do not leak
// into the v4.0 wire for already-shipped clients.
//
// `loginCapability` points at the hand-frozen `providerLoginCapabilitySchemaV40`
// for the same reason the shape itself is hand-frozen: pinning the shape's KEYS
// while leaving one of them wired to a live sub-schema leaves that sub-schema
// free to grow on every line this shape backs (v4.0, v5.0, v6.0 list responses
// and the @2.1 mutation echo). See that schema's comment.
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

// THERE IS NO `providers.list@7.1`. One was opened for the auth-aware
// enablement pair (`enablementMode` / `enablementSource`) and removed with
// them, before either reached a tag: those two optional fields were the
// minor's ENTIRE delta over v7.0, so with enablement back to a plain sticky
// boolean the line carried nothing v7.0 did not already carry. A minor that
// adds no field is not a cheap compatibility cushion - it is a second name
// for one shape, and every downgrade bridge in major 7 would have to keep
// choosing between them. v8.0 (Reasonix + per-profile eligibility) therefore
// upgrades straight from v7.0.
//
// `agent.gui.listHarnesses@7.1` is a different story and DOES survive: its
// delta was `authStatus`, which the picker still renders (an enabled provider
// whose account is signed out dims rather than vanishing), so that minor has
// real content.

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

export {
  DEFAULT_PROVIDER_NATIVE_CAPABILITIES,
  type ProviderNativeCapabilities,
};

// ── Frozen major-2.1 mutation-response provider state (pre-registry) ───────
// The same freeze discipline as `providerMutationCliStateSchemaV20` above,
// one minor later - and applied for the same reason it was needed there.
//
// The 2.1 line shipped (host-v1.1.7) as "the frozen 2.0 mutation shape plus
// `profiles[]` plus the code-paste-capable login capability", but it was
// WIRED to the LIVE `providerCliStateSchema` instead of a pinned shape. So
// when the provider-pack-registry fields (`managedInstallState`,
// `versionVisibility`, `advisory`) landed on the live state they silently
// leaked onto ten already-released @2.1 echoes that no released peer ever
// sends - exactly the drift the 2.0 pin was introduced to stop after
// `profiles` did the same thing. Pinning the shape here restores the released
// 2.1 wire byte-for-byte.
//
// This is the honest model, not merely a compat patch: a state echo can never
// carry registry state in the first place. Enabling a provider, setting an
// API key, or completing a login cannot change what is installed, so
// `providers.list` - whose v5.0 line is properly versioned for these fields -
// is their only carrier. Do not add new fields here; add them to the live
// `providerCliStateBaseShape` and let `providers.list` publish them.
//
// The field set reuses `providerCliStateBaseShapeV40` (the list line's
// hand-frozen v4.0 shape) because that is exactly what 2.1 released. Both are
// frozen, so neither can drift into the other. `providerId` stays the LIVE
// enum for the same reason the 2.0 pin keeps it: an echo returns the id the
// caller just named, so enum growth stays request-gated (see the
// `providers.set*` / `providers.add*` entries in compat-exceptions.json).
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
export type ProvidersSetSelectionResponse = z.infer<
  typeof providersSetSelectionResponseSchema
>;

export const providersAddCustomPathRequestSchema = lazySchema(() =>
  z.object({
    providerId: providerIdSchema,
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
export type ProvidersAddCustomPathResponse = z.infer<
  typeof providersAddCustomPathResponseSchema
>;

export const providersRemoveCustomPathRequestSchema = lazySchema(() =>
  z.object({
    providerId: providerIdSchema,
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
export type ProvidersRemoveCustomPathResponse = z.infer<
  typeof providersRemoveCustomPathResponseSchema
>;

/**
 * `providers.setEnabled@2.1` request (classic enable/disable).
 *
 * `enabled` is REQUIRED and stays required: 2.1 is a released line, and
 * demoting a required property to optional is a wire break in the dangerous
 * direction - this tree would start emitting payloads omitting `enabled` that
 * a released peer cannot parse. Native mutations therefore do NOT fold onto
 * this carrier; they ride the dedicated optional `providers.nativeMutate@1.0`
 * method instead (see `registry.ts`).
 */
export const providersSetEnabledRequestSchema = lazySchema(() =>
  z.object({
    providerId: providerIdSchema,
    enabled: z.boolean(),
  }),
);
export type ProvidersSetEnabledRequest = z.infer<
  typeof providersSetEnabledRequestSchema
>;

/**
 * `providers.setEnabled@2.1` response. Returns classic `state` only - 2.1 is
 * released and its response shape is frozen. Native mutation results come back
 * on `providers.nativeMutate@1.0` instead.
 */
export const providersSetEnabledResponseSchema = lazySchema(() =>
  z.object({
    state: providerMutationCliStateSchemaV21,
  }),
);
export type ProvidersSetEnabledResponse = z.infer<
  typeof providersSetEnabledResponseSchema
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

// No released `providers.setEnabled@2.2` carries a `mode`. One was opened to
// carry an optional tri-state `mode` for a three-way Auto/On/Off settings
// control; that control is gone, and `mode` was the minor's entire delta over
// 2.1. `enabled` - a required boolean since 2.0 - is once again the whole
// request, which is what the method's name has always promised.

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
 * `providers.startLogin@1.1` request - adds `profileId` (re-authenticate an
 * existing managed profile's isolated config dir) and `createProfile` (mint a
 * brand-new profile - create its dir, seed it from the ambient snapshot, then
 * spawn the login CLI against it - see the decision log's "Add profile flow").
 * `profileId` and `createProfile` are mutually exclusive from the caller's
 * point of view; the resolver treats a non-null `createProfile` as
 * authoritative when both are somehow set. Both default to `null`, which
 * preserves today's exact behavior (re-auth whatever binary/dir is currently
 * selected for this provider, no profile dir override) - so old clients that
 * predate profiles are unaffected.
 *
 * `createProfile.shareSkillsAndPlugins` was added in place while this surface
 * was unreleased, which was the established precedent then - see `profileId`/
 * `createProfile` themselves, added the same way onto the v1.0 base. It is
 * NOT precedent now: `released-baseline-surface.json` carries
 * `providers.startLogin` at canonical `@1.1` with this exact field in its
 * request, so the line is frozen and a further field costs a new minor. Claude
 * profile creation only: dir-symlinks `skills/`/`plugins/` to ambient instead
 * of copying (shadow-home plan §6). Defaults to `false` (copy, today's
 * behavior) so old clients that predate the checkbox are unaffected; every
 * other provider ignores it.
 */
export const providersStartLoginRequestSchemaV11 = lazySchema(() =>
  providersStartLoginRequestSchema.extend({
    profileId: z.string().nullable().default(null),
    createProfile: z
      .object({
        // User-chosen label. Empty string defers naming to the login probe's
        // resolved identity (renderer default: email prefix) - the host
        // applies its own placeholder until then; rename later via
        // `providers.setEnabled`'s `profileAction`. Capped (not `.min(1)` -
        // empty is the deferred-naming signal above) so a hostile label
        // can't bloat the registry file or break layout downstream
        // (durability audit B6).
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

/**
 * Why `started` is false when the sign-in has NOT failed: the host is still
 * getting there, and asking again is the right move. Null on success and on
 * every outcome that is final for this attempt.
 *
 * Deliberately not more members of `failure`. That field's contract is a
 * reason the attempt is over, and a caller that renders it as an error is
 * reading it correctly; these two are the opposite claim.
 *
 * `pack_preparing`: the provider's managed pack is queued or downloading, so
 * there is no binary to spawn yet. Asking is what put it at the front of the
 * queue; asking again reports how far it has got (`pack.percent`) and starts
 * the sign-in once it has landed.
 *
 * `starting`: the login child is running and has not produced its sign-in URL
 * within this call's wait. The host keeps the child alive, and a further
 * `providers.startLogin` for the same target attaches to it rather than
 * spawning another. The same target is the same `profileId`, or for a create
 * the same `createProfile` request (label and sharing choice): the host
 * continues the profile it minted for the first call rather than minting
 * another, so the caller repeats its request unchanged. A caller that stops
 * asking releases the child with `providers.cancelLogin`. Antigravity's server takes 36 to 42 s to answer
 * `initialize` on Windows, which no single call inside the transport's
 * response budget can wait out.
 */
export const providerLoginPendingSchema = lazySchema(() =>
  z.enum(["pack_preparing", "starting"]),
);
export type ProviderLoginPending = z.infer<typeof providerLoginPendingSchema>;

/**
 * The provider's managed pack, as the sign-in found it, when the pack is the
 * reason there was nothing to spawn. Null whenever a binary was resolved.
 *
 * `reason` decides which of two opposite things this says. Null: a transfer
 * is queued or running, `percent` is how far it has got (null when the host
 * cannot know - queued behind another pack, or fetched by a sibling host),
 * and the response carries `pending: "pack_preparing"`. Non-null: the install
 * FAILED, this attempt is over, and the value is the same reason the
 * provider's `managedInstallState` reports on `providers.list` - repeated here
 * because the caller is rendering the outcome of THIS call and its copy of
 * the list may be a quarter of an hour old. `retryAtMs` is when the host
 * tries again by itself; `providers.ensurePack` is how a user does it now.
 *
 * Every field degrades rather than throws. A reason this build has never
 * heard of is still a failed install, so it reads as `unknown`, not as a
 * download in progress.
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
 * `providers.startLogin@1.3` response - adds `pending` and `pack`. Request is
 * unchanged from v1.1. Both are new KEYS, so a v1.2 caller loses them to its
 * own schema's strip: it sees `started: false` with no failure, exactly what
 * it saw before this minor, while the child it would have been told about
 * stays alive for its next call to attach to.
 *
 * `.catch(null)` on both, which also covers a body that omits them. A value
 * a later host adds to `pending` reads as null here - "not started", with no
 * promise that asking again helps - rather than failing the whole response.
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
 * `providers.awaitLogin@2.1` request. Blocks until an in-flight
 * `providers.startLogin` child finishes (the browser loopback completes or the
 * CLI exits), then returns the freshly re-probed state - the honest "did the
 * reconnect work?" signal, so the GUI awaits this instead of polling auth
 * status. MCP auth polling is NOT folded onto this released carrier; it uses
 * the dedicated optional `providers.awaitMcpAuth@1.0` method.
 */
// `profileId` mirrors `providers.startLogin`'s request field so the caller
// awaits the same profile-scoped login child it started.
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
export type ProvidersAwaitLoginRequest = z.infer<
  typeof providersAwaitLoginRequestSchema
>;

/**
 * Why a provider refused a sign-in the user completed in the browser, in the
 * provider's own words, and where it sends the user to resolve it.
 *
 * The consent page can succeed and the provider still turn the account away
 * afterwards: Antigravity asks Google whether the account may use it, and an
 * account Google wants verified first is refused with a verification link.
 * The provider discards the sign-in, so nothing about the account changed.
 *
 * `reason` is text the provider wrote. A client renders it as text, never as
 * markup. `actionUrl` is an `https` link the host has already checked against
 * the provider's own sign-in hosts, or null when the provider offered none.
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
    // The provider's state after the login child closed and auth was re-probed.
    // Null when no login was in flight for this provider (nothing to await),
    // and when the provider approved a sign-in the host could not install
    // into the account's home: the account is what it was before, so a
    // re-probed state would show the previous account and read as this
    // sign-in's success. Either way nothing about the provider changed, and a
    // caller reads null as "the sign-in did not complete".
    state: providerMutationCliStateSchemaV21.nullable(),
    // Create-profile only: when the authenticated account already belongs to
    // an active profile, the host discards the pending profile instead of
    // activating a duplicate and identifies the existing profile here. Ships
    // with `providers.awaitLogin@2.1`; the frozen 2.0 response below never
    // carried it.
    existingProfileId: z.string().nullable().default(null),
    // Code-paste only: true when this call resolved because a previously
    // submitted `providers.submitLoginCode` was rejected by the exchange (the
    // login child exited nonzero without auth success on re-probe - see the
    // code-paste decision log's "Failure classification" row), distinct from
    // the default outcome (a successful re-probe, or nothing was in flight).
    // The GUI uses this to drive its bounded auto-restart (decision log's
    // "Bad-code recovery" row) instead of surfacing a generic failed state.
    // Added as a bare additive field while the 2.1 line was unreleased (same
    // precedent as `providers.startLogin@1.1`'s
    // `createProfile.shareSkillsAndPlugins`): old hosts never emit it and
    // `.default(false)` keeps old-client parses byte-identical to today.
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
    // Non-null when the provider refused the sign-in after the browser leg
    // (`providerLoginRefusalSchema`). `state` is null then: the refusal is
    // the answer, and a re-probe would describe whatever account was there
    // before. A 2.1 caller drops the key and reads the null state as "the
    // sign-in did not complete", which is still true.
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
export type ProvidersAwaitLoginResponse = z.infer<
  typeof providersAwaitLoginResponseSchema
>;

/**
 * Client-side response-frame budget for `providers.awaitLogin`, which is a
 * long-poll: the host's response is contractually silent until the OAuth
 * login child terminates. A transport-default frame timeout (~30 s) misreads
 * that silence as a dead host and abandons a healthy in-flight sign-in as
 * soon as the user takes longer than the timeout in the browser.
 *
 * Derivation: the host's login timeout is now a rolling deadline (see the
 * code-paste decision log's "Timeouts" row) - each `providers.touchLogin`
 * keepalive or `providers.submitLoginCode` submit resets the kill timer to
 * 3 minutes out, hard-capped at 15 minutes from spawn - so a child can
 * legitimately stay alive up to 15 minutes even while the long-poll caller
 * sees no traffic. 16 minutes covers that hard cap plus slack for the await
 * path's own bounded auth re-probe before the response is framed. The host
 * must keep its internal deadline strictly under this budget - clients wait
 * exactly this long before declaring the call dead.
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

// `providers.cancelLogin@1.1` request - adds `profileId`, mirroring
// `providers.startLogin@1.1`, so the caller cancels the same profile-scoped
// login child it started. Shipped as a minor (not an in-place edit to v1.0,
// which every released peer already negotiates): `profileId` defaults to
// `null`, byte-identical to today's request, so old clients are unaffected.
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
// These carry the MCP/plugins/skills payloads that used to fold onto the
// released `providers.startLogin@1.1` / `awaitLogin@2.1` / `cancelLogin@1.1` /
// `setEnabled@2.1` carriers. Folding grew already-released wire shapes, which
// the compat gate correctly rejects: a released line is frozen. Because they
// are brand-new METHOD NAMES they ride the optional-capability channel with
// `degrade: { kind: "unsupported" }` (see `registry.ts`), so a host that
// predates them fails these calls per-call with upgrade guidance instead of
// failing the whole handshake.
//
// Unlike the carrier fields, `result` here is non-nullable: these methods
// exist only to serve native actions, so "no payload" is not a reachable
// success state - the resolver either answers with a result (including the
// typed `error`/`unsupported` arms) or throws.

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

/** `providers.nativeMutate@1.5` response: the promote arm's seven codes. */
export const providersNativeMutateResponseSchemaV15 = lazySchema(() =>
  z.object({ result: nativeMutationResultSchemaV15 }),
);
export type ProvidersNativeMutateResponseV15 = z.infer<
  typeof providersNativeMutateResponseSchemaV15
>;

// ── Model providers (optional capability channel) ──────────────────────────
//
// Four dedicated methods for the Model Providers tab, registered with
// `degrade: { kind: "unsupported" }` exactly like the `providers.mcpAuth` trio
// above and for the same reason: they are new METHOD NAMES, so an older host
// fails them per call with upgrade guidance instead of failing the handshake.
//
// Dedicated methods rather than new arms on `providers.list`'s `native`
// carrier or on `providers.nativeMutate`. Both of those are released shapes,
// and both bake the MCP model into their payloads - `nativeListQuerySchema`
// carries a scope tuple every arm must answer, `nativeAuthActionSchema` a
// `serverName`. Upstream LLM credentials have neither: no project scope, no
// server. Widening those unions would grow a released wire shape (which the
// compat gate rejects) in order to model fields that are meaningless here.
//
// `result` is non-nullable on all four, matching the mcpAuth trio: these
// methods exist only to serve this surface, so "no payload" is not a reachable
// success state - the resolver answers with a result (including the typed
// `error` / `unsupported` arms) or throws.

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

/** `providers.listModelProviders@1.0` response. */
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
 * `providers.cancelModelProviderAuth@1.0` response. `cancelled` reports
 * whether a pending attempt was actually found and torn down, distinct from
 * `result`, which describes the resulting auth state - cancelling an attempt
 * that already completed, expired or was superseded is `cancelled: false` with
 * a perfectly normal result.
 *
 * Cancel is best-effort and LOCAL: upstream exposes no OAuth-cancel endpoint,
 * so this discards the pending attempt and releases its server lease. It never
 * claims to have revoked anything on the provider's side.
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
 * Relay a pasted authorization code to an in-flight `providers.startLogin`
 * child's stdin (see the code-paste decision log's "Mechanism" row).
 * `profileId` mirrors `providers.startLogin@1.1`'s convention - the same
 * profile-scoped login child the caller started - and defaults to `null`
 * for the legacy (no-profile-override) login. The exchange outcome itself
 * (accepted vs rejected by claude.ai) is NOT carried here: submitting only
 * confirms the code reached a live child; the real outcome surfaces later
 * via the existing `providers.awaitLogin` long-poll (see that response's
 * `codeRejected` flag) or, after an auto-restart, a fresh login.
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
 * `accepted`: the code reached a live login child (a real exchange attempt
 * is now underway, or the child re-armed after a malformed paste - see the
 * decision log's "Malformed paste" row); await the result via
 * `providers.awaitLogin`. `noActiveLogin`: no login child is running for
 * this provider/profile (already finished, cancelled, or timed out) - the
 * caller should start a fresh login instead of waiting.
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
 * Keepalive for an in-flight `providers.startLogin` child: resets the
 * host's rolling kill timer without submitting a code (see the code-paste
 * decision log's "Timeouts" row - each keepalive or submit resets the timer
 * to 3 minutes out, hard-capped at 15 minutes from spawn). The GUI fires
 * this while the user is still away in the browser so a slow copy-paste
 * doesn't race the kill timer. `profileId` mirrors the same profile-scoped
 * convention as `providers.submitLoginCode`; unlike that request this
 * method has no pre-profile legacy shape to stay compatible with, so the
 * field is required rather than defaulted.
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
 * Start (or restart) a host-owned terminal running this provider's login
 * command, for providers whose capability declares `terminalLogin`. The host -
 * not the client - creates the PTY: only the host can build the provider's
 * spawn env (binary path, profile overrides, `COPILOT_AUTO_UPDATE=false`) and
 * pick the cwd, and a plain `terminal.create` would get bare filtered
 * `process.env` in a surface that has no cwd of its own. The client's job is
 * to render the session the host names back.
 *
 * This is the FROZEN `@1.0` request: `epicId` scopes the session to an epic's
 * Terminals surface, the only surface that existed when the method shipped.
 * `@2.0` below replaces it with a `TerminalScope`, exactly as
 * `terminal.create@2.0` did, so the landing page's independent terminal panel
 * can host a sign-in too. Never edit this shape in place; the registry's
 * v1.0 line binds it.
 *
 * `cols`/`rows` are the size the PTY is opened at, applied while the shell's
 * output is still buffered so its first redraw is not torn; they are an
 * INITIAL size, not a promise about the user's viewport - the tile resizes on
 * mount, and today's client sends a fixed 80x24. A host must not treat them
 * as the real geometry (no sizing heuristics, no resize-suppression window).
 *
 * No `profileId`: terminal login is Copilot-only today and Copilot has no
 * managed profiles, so the field could only ever carry the ambient sentinel -
 * a value with two live spellings in the host (`"ambient"` on the wire, `null`
 * in the domain) and therefore a way for one provider to end up with two
 * "single" login shells. If terminal login ever reaches a provider WITH
 * managed profiles, add the field then and normalize it at the resolver
 * boundary.
 *
 * No `desiredSessionId` either: the host mints a fresh one per attempt. A
 * reused id is what makes a retry silently fail - a killed session lingers
 * `exited` in the host's grace window, so a readiness watch armed on that id
 * settles immediately and the login command is never delivered, and a reused
 * tile id re-focuses the previous, permanently dead tile.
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
 * Canonical `@2.0` request. `scope` replaces `epicId`: `{ kind: "epic" }`
 * lands the sign-in terminal in that epic's Terminals surface exactly as
 * `@1.0` did, and `{ kind: "independent" }` lands it in the landing page's
 * terminal panel - the surface a provider that is signed out BEFORE any epic
 * exists can actually reach. A field rename is not additive, so this rides a
 * new major (the `terminalScopeSchema` comment records why); the registry's
 * v1.0→v2.0 upgrade folds an old client's `epicId` into an epic scope, and
 * the downgrade refuses an independent scope against an old host (that
 * refusal IS the feature gate - the old host has no surface to put it in).
 *
 * Everything the `@1.0` doc says about `cols`/`rows`, the absent `profileId`
 * and the absent `desiredSessionId` holds unchanged here.
 *
 * The epic arm keeps `@1.0`'s non-empty floor on `epicId` rather than
 * borrowing `terminalScopeSchema`'s bare string: an empty id decodes fine and
 * then names no surface, leaving the host holding a live sign-in PTY nothing
 * can list. Same inferred type as `TerminalScope`, so the host passes it
 * through unchanged.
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
export type ProvidersStartTerminalLoginRequestV20 = z.infer<
  typeof providersStartTerminalLoginRequestSchemaV20
>;

/**
 * `sessionId` is the freshly created session - the client opens it as a tile
 * and ATTACHES; it must never `terminal.create` that id itself.
 *
 * `replacedSessionId` is the previous login session this attempt killed, or
 * `null` on a first attempt. Every click starts a fresh sign-in (a completed
 * login leaves an idle interactive shell behind that carries no state worth
 * resuming), so the client closes any open tile bound to this id before
 * focusing the new one - otherwise the retry lands on a tile that can never
 * come back to life.
 */
export const providersStartTerminalLoginResponseSchema = lazySchema(() =>
  z.object({
    // Bounded like the request's `epicId`: an empty id decodes fine and then
    // vanishes downstream - `useFocusEpicTerminalSession` returns early on a
    // zero-length session id - leaving the host holding a live sign-in PTY with
    // no tile and no error. The host mints a uuid so this is a contract floor,
    // not a live defect.
    sessionId: z.string().min(1),
    replacedSessionId: z.string().nullable(),
  }),
);
export type ProvidersStartTerminalLoginResponse = z.infer<
  typeof providersStartTerminalLoginResponseSchema
>;

/**
 * `providers.ensurePack@1.1` adds an optional `pack` filter so a multi-pack
 * provider picker (such as Antigravity's `agy` CLI table, which manages only
 * `antigravity-cli`) can retry that specific pack without touching the legacy
 * `antigravity` server pack. Omitting `pack` preserves `@1.0`'s meaning
 * ("ensure every eligible pack owned by `providerId`").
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
 * The pack's state as of the kick, in the same vocabulary `providers.list`
 * carries. `null` where that field is null there: the provider has no managed
 * pack on this host (store not managed, or a provider the staged rollout has
 * not cut over), so there was nothing to ensure.
 *
 * A host with no install machinery at all does NOT answer null here - it
 * refuses the call with an error. Null and "refused" would otherwise be the
 * same response, and a client cannot tell a kick it should poll for from one
 * that did nothing and never will. That is how a retry affordance stays
 * offered forever for a click that cannot work.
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
// Each is a BRAND-NEW METHOD NAME at `@1.0`, and `providers.ensurePack@1.0`
// above is left byte-identical. That split is deliberate and is not a style
// choice: a rename cannot be a version bump. `ensurePack` is a released method
// name, and a version bump on it would tell a peer "same method, richer shape"
// when the truth is "different method entirely" - while REMOVING the old name
// is fatal to the handshake for every peer that still lists it. New behaviour
// that is not the old method's behaviour gets a new name, and the new name
// rides the optional-capability channel (`degrade: { kind: "unsupported" }` in
// `registry.ts`) so a host predating it refuses these calls per-call with
// upgrade guidance instead of failing the whole connection.
//
// All four are keyed by `packId`, never by provider (D5): the store is
// machine-shared and one pack serves several providers, so a per-provider
// mutation would be one provider silently rewriting a cell three others read.
//
// TYPED RESULTS, not thrown errors, for the refusals a USER can act on -
// same `{ ok: true, … } | { ok: false, code, detail }` shape the native
// surface uses. The split is about who the message is for: a refusal the user
// can do something about (switch away from the current version first, pick a
// version at or above the floor) is a typed result the panel renders on the
// row it belongs to. A caller BUG or a host that has no install machinery at
// all is not - those throw, exactly as `providers.ensurePack` refuses rather
// than answering null. An unknown `packId` is in the second class.

/**
 * User-requested download of one specific version, installed into the
 * versioned store WITHOUT flipping `current` (the manager's download/flip
 * split exists for this call). Non-blocking, like `providers.ensurePack`:
 * returns the version's state as of the kick and never awaits the transfer.
 *
 * The refusal codes are one-per-producer-outcome; the reasoning for each, and
 * for why none of them may be folded into another, lives on the `code` enum in
 * `providersInstallPackVersionResultSchema` below.
 *
 * The distinction that drives the UI: `condemned` is TERMINAL - a persisted
 * verdict that this build is defective on this machine, so no retry can ever
 * succeed and the row must draw no retry affordance. `unfetchable` means the
 * registry has nothing to fetch for this version right now (head-pruned, or a
 * yank tombstone whose assets are gone); the bytes are missing, not broken, and
 * a later head refresh can legitimately change the answer. Rendering the first
 * as retryable is offered-then-failed forever; rendering the second as terminal
 * buries a version that may come back. The three certification refusals sit in
 * a third group again - not retryable, but not terminal either: they change if
 * the publisher raises the floor's ceiling or lifts a yank.
 *
 * NOT modelled here on purpose: a live SIBLING HOST already fetching these
 * bytes. That is `downloading` with a null percent on the version's
 * `installState`, never a refusal - the transfer is progressing, just not under
 * this host's control, and reporting it as an error would tell the user a
 * download broke while it is actively running on the same machine.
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
      // ONE MEMBER PER PRODUCER OUTCOME, deliberately. The host resolves a
      // user-picked version through `resolveUserPickedProviderPackTarget`, whose
      // result is a four-arm union that fans out to exactly these six refusals
      // (`refused` -> `invalid-version`; `ineligible` ->
      // `below-security-floor` / `host-ineligible` / `yanked`; plus
      // `unfetchable` and the terminal `condemned` verdict). Keeping the mapping
      // 1:1 is the point: it is total and mechanical, so no host author has to
      // pick a "closest fit" and no later reader has to reverse-engineer which
      // real outcome a collapsed code stood for. (`pin-below-floor` was the
      // seventh member until the 2026-08-12 D1 revision made below-pin versions
      // an ordinary, certification-gated offer.)
      //
      // The temptation was to fold the three `ineligible` reasons into
      // `unfetchable`. That is wrong on the facts and wrong in the copy it
      // produces. An ineligible version is DISALLOWED, not missing: its assets
      // usually exist and the host refuses to serve them, whereas `unfetchable`
      // means the registry has nothing to hand over (head-pruned, or a yank
      // tombstone that outlived its assets). Rendering "couldn't download" for
      // "below the publisher's security minimum" is precisely the
      // offered-then-failed copy D2 exists to remove - the user retries a
      // download that is refused by policy and can never succeed.
      //
      // Likewise `condemned` is not a spelling of any of these: it means the
      // bytes were digest-verified and only then found defective ON THIS
      // MACHINE, so it is terminal and must draw no retry affordance. Disallowed
      // and defective are different sentences to write.
      //
      // `below-security-floor` / `host-ineligible` / `yanked` reuse the
      // `providerPackVersionCertificationSchema` vocabulary on purpose, so a
      // renderer writes one copy string per certification and reuses it here
      // instead of parsing `detail` (which stays operator-facing, never primary
      // copy - same rule as every other typed error in this file).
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
 * Delete one installed version's bytes.
 *
 * `deferred-locked` is the one member of this enum that is NOT a failure -
 * called out here the way `unrepairable` is called out on
 * `providerManagedInstallErrorReasonSchema`, and for the same reason: an enum
 * whose members are all read as "it broke" will be rendered that way. It means
 * the binary is locked right now (Windows, or a turnover-only pack), so the
 * delete was RECORDED and the boot GC pass will carry it out. The row says
 * "Removes when no longer in use". A renderer that draws it as an error tells
 * the user their delete failed when it is queued and will happen.
 *
 * The other three are genuine refusals with a user-visible next step:
 * `is-current` ("switch to another version first"), `holder-reserved` (a live
 * session pinned this dir for its whole life - it goes when that session
 * ends), `quarantine-reserved` (the host is holding the dir as evidence of a
 * failed verification).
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
 * Pin this pack to a version, or clear the pin. `version: null` is the clear
 * ("use latest automatically"), which is why it is nullable rather than a
 * separate method - the two are one user-facing control.
 *
 * Setting a pin implies NOTIFY-ONLY for newer versions (D4): there is no
 * background pre-staging, so a pinned pack announces a new version and waits
 * for the user to ask, identical to the paused surface.
 *
 * A pin below the baked pin is honoured (D1 as revised 2026-08-12): target
 * derivation consults the user pin before the baked pin, so no flip-back
 * follows, and the only server-side bounds are the signed refusal facts
 * below - which must hold server-side because the UI is not the only caller
 * and a stale client can ask for anything.
 *
 * `below-security-floor` and `host-ineligible` are signed positive refusal
 * facts. Unlike a yanked or uncertified installed copy (D8), neither may
 * become this pack's durable pin or `current` binary, even for a stale client
 * that bypassed the panel's disabled affordance.
 *
 * `verification-failed` covers the D15 re-verification the flip performs
 * inside the install lock: the pin record is written FIRST (a crash between
 * pin and flip converges toward the pin on the next tick, which is safe), then
 * the target dir is re-verified before `current` moves. If that verification
 * fails the pin is rolled back, and the caller has to be told the difference
 * between "your pin was refused" and "your pin was accepted and then undone" -
 * otherwise the panel shows a pin that silently is not in force.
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

/**
 * Set the per-pack auto-download policy. Default on, which is today's
 * behaviour (newest eligible auto-installs and, absent a pin, becomes
 * current). Off means a newer eligible version only NOTIFIES - the download
 * waits for the user.
 *
 * Turning it off does not soften the security floor: the floor is not advisory
 * (D2), so when it passes the installed current the managed lane stops serving
 * that copy whether or not auto-download is paused. The download waits for the
 * user; the consequence does not.
 *
 * No typed-error arm - there is no refusal a user can act on here. Writing the
 * policy either succeeds or the call throws (unknown pack, unwritable store),
 * which is the same division the block comment above draws.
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
// `providers.setNativeSubagents` writes the per-provider `nativeSubagents`
// switch (the row field above) - a brand-new method at `@1.0`, registered
// `degrade: unsupported` like `providers.setAutoJudge`, whose shape it copies:
// keyed by HARNESS on the wire (the live GUI enum; the host re-validates
// against its own roster), stored per provider, and echoing the persisted
// value so the settings row can settle on truth.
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
// `providers.setNativeMemory` writes the per-provider `nativeMemory` switch
// (the row field above) - a brand-new method at `@1.0`, registered
// `degrade: unsupported` like `providers.setNativeSubagents`, whose shape it
// copies: keyed by HARNESS on the wire (the live GUI enum; the host
// re-validates against its own roster), stored per provider, and echoing the
// persisted value so the settings row can settle on truth.
//
// There is deliberately no "and also tell me whether it applied" field: a
// provider this host cannot enforce the switch for is refused outright rather
// than answered with a value, because a successful-looking response carrying
// an unenforced `false` is exactly the cosmetic switch this must not be.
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
// Whether every Claude Code session this host starts may use Claude's own
// artifact feature. Claude Code only, so a pair of its own rather than a
// field on every `providers.list` row. Both are new names at `@1.0` on the
// optional-capability channel: a host that predates them refuses per call,
// and the client draws no switch. `set` echoes the stored value so the
// settings row can settle on it.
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
// `providers.setModelProviderHidden` shows or hides ONE upstream model
// provider in Traycer's model pickers (the row's `hiddenModelProviders`) - a
// brand-new method at `@1.0`, registered `degrade: unsupported` like
// `providers.setNativeSubagents`. One id per call rather than the whole list,
// so two quick flips on different rows cannot overwrite each other: the host
// applies each one to the list it has stored. The response echoes the stored
// list so the Settings rows can settle on truth.
//
// Keyed by HARNESS on the wire like its neighbours; the host refuses a harness
// with no Model Providers tab, the only place a person can make this choice.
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
// Another BRAND-NEW method name at `@1.0`, riding the same
// optional-capability channel as the version-manager mutations above and for
// the same reason: a host that predates it must refuse the call per-call with
// upgrade guidance rather than fail the handshake.
//
// It is not one of those mutations. Nothing here writes the store - it runs
// the discovery poll this host otherwise only runs on its own jittered
// ticker, so a user who knows a version was just published does not have to
// wait out the period to see it.

/**
 * Run the pack-discovery poll for one pack now.
 *
 * Keyed by `packId`, never by provider (D5): the head this polls belongs to
 * the PACK, and one pack serves several providers, so a per-provider request
 * would resolve to the same pack from several ids and poll one head once per
 * provider.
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
 * What the poll did to this host's knowledge of the pack.
 *
 * `moved` means THIS HOST'S target knowledge changed - a new head revision,
 * generation or floor, the first population of a never-derived pack, or a
 * sibling host's pin/install move. It does NOT mean a newer version exists;
 * read `providers.list`'s `updateAvailable` for that. `unchanged` covers a
 * 304, an identical revision, and a pack this host has never seen that the
 * registry has not published yet.
 *
 * `unreachable` and `unusable` are both failures and are NOT interchangeable.
 * `unreachable` is the transport class - timeout, 403, 5xx, an unopenable
 * keyring - and leaves existing knowledge in place, so the honest copy is
 * "couldn't reach the registry, try again". `unusable` means the registry
 * answered and the answer could not be trusted (stale head, schema error, no
 * generation this host supports); a pack that WAS known has its update
 * knowledge cleared until a later check succeeds. Collapsing the two into one
 * "check failed" would offer a retry for an answer that will not change and
 * would hide the cleared knowledge behind a transient-sounding message.
 */
export const providerPackRefreshOutcomeSchema = lazySchema(() =>
  z.enum(["moved", "unchanged", "unreachable", "unusable"]),
);
export type ProviderPackRefreshOutcome = z.infer<
  typeof providerPackRefreshOutcomeSchema
>;

/**
 * Same `{ ok: true, … } | { ok: false, code, detail }` shape the per-pack
 * mutations use, so the panel's refusal handling stays uniform across the
 * popover's controls.
 */
export const providersRefreshPackDiscoveryResultSchema = lazySchema(() =>
  z.union([
    z.object({
      ok: z.literal(true),
      outcome: providerPackRefreshOutcomeSchema,
    }),
    z.object({
      ok: z.literal(false),
      // Two members, both typed rather than thrown because the panel has a
      // specific sentence to put ON THE ROW for each - a thrown error only ever
      // reaches a generic toast.
      //
      // `discovery-unavailable` means this host has no discovery machinery to
      // run at all right now (an abandoned or failed boot chain, or a call
      // landing in the window before the ticker is constructed): update checks
      // are off on this host, not broken for this pack. `pack-disabled` means
      // the provider is turned off, and the scheduled poll deliberately never
      // includes a disabled pack - the popover stays reachable for one because
      // version staging has no enablement refcount - so enabling it is the
      // user's next step.
      //
      // An unknown `packId` is NOT a member: it is a caller bug and throws.
      // `detail` stays operator-facing and is never primary copy, same rule as
      // every other typed error in this file.
      code: z.enum(["discovery-unavailable", "pack-disabled"]),
      detail: z.string().nullable(),
    }),
  ]),
);
export type ProvidersRefreshPackDiscoveryResult = z.infer<
  typeof providersRefreshPackDiscoveryResultSchema
>;

/** Response envelope, shaped like every sibling's in this group. */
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

// Accepts the live state or either frozen mutation-v2.0/v2.1 state and
// downgrades it to the frozen v1.0 shape for the unswept mutation v2->v1
// bridges. A provider outside v1.0's id set fails `providerCliStateSchemaV10`
// and returns `null`.
export type DowngradableToV10ProviderState = (
  | ProviderCliState
  | ProviderMutationCliStateV20
  | ProviderMutationCliStateV21
) & {
  profiles?:
    | ProviderCliState["profiles"]
    | ProviderMutationCliStateV21["profiles"];
  nativeCapabilities?: ProviderNativeCapabilities;
  managedInstallState?: ProviderCliState["managedInstallState"] | null;
  versionVisibility?: ProviderCliState["versionVisibility"];
  advisory?: ProviderCliState["advisory"];
  cliBinaryResolved?: ProviderCliState["cliBinaryResolved"];
  packId?: ProviderCliState["packId"];
  managedVersions?: ProviderCliState["managedVersions"];
  managedVersionsUnavailable?: ProviderCliState["managedVersionsUnavailable"];
  nextRunBinary?: ProviderCliState["nextRunBinary"];
  autoJudge?: ProviderCliState["autoJudge"];
  macosRequirement?: ProviderCliState["macosRequirement"];
  nativeSubagents?: ProviderCliState["nativeSubagents"];
  managedLines?: ProviderCliState["managedLines"];
  chatsFollow?: ProviderCliState["chatsFollow"];
  nativeMemory?: ProviderCliState["nativeMemory"];
  nativeMemorySupported?: ProviderCliState["nativeMemorySupported"];
  hiddenModelProviders?: ProviderCliState["hiddenModelProviders"];
  antigravityCliPicker?: ProviderCliState["antigravityCliPicker"];
  antigravityCli?: ProviderCliState["antigravityCli"];
  usageReporting?: boolean;
  localSignIn?: ProviderLocalSignIn;
  loginCapability:
    | ProviderLoginCapability
    | ProviderLoginCapabilityV40
    | ProviderLoginCapabilityV10
    | null;
};

export function downgradeProviderCliStateToV10(
  state: DowngradableToV10ProviderState,
): ProviderCliStateV10 | null {
  // `providerCliStateSchemaV10` is a `z.strictObject`, so it REJECTS any key it
  // doesn't model. Drop later-than-v1.0 fields before the parse — otherwise
  // every provider fails the parse and silently vanishes from the downgraded
  // payload for v1.0 clients.
  // - `availabilityPending` (v2.0+)
  // - `profiles` (v4.0+) — must never reach a v1.0 caller; also keeps
  //   profile identity (email, label) off the wire for peers that never
  //   negotiated profile support. Labelled "unreleased" until the baseline
  //   caught up; it is in every released major from 4.0 through the canonical
  //   8.0, which is exactly why this drop is load-bearing rather than
  //   defensive.
  // - `nativeCapabilities` (v3.1 / v2.1+) — CRITICAL silent-data-loss trap
  // - `managedInstallState` / `versionVisibility` / `advisory` — the
  //   provider-pack-registry fields.
  // - `cliBinaryResolved` — the binary-absent explanation field.
  // - `macosRequirement` (v10.2) — list-only host macOS requirements.
  // - `nativeSubagents` (v10.5) — the per-provider native subagent setting.
  // - `managedLines` (v10.6) — OpenCode's per-line managed packs.
  // - `chatsFollow` (v10.7) — whether existing chats follow the selection.
  // - `nativeMemory` / `nativeMemorySupported` (v10.8) — the per-provider
  //   native-memory switch and its enforceability.
  // - `hiddenModelProviders` (v10.10) — the model providers hidden from
  //   Traycer's pickers.
  // - `antigravityCliPicker` (v10.17) — which Antigravity table the row
  //   projects.
  // - `antigravityCli` (v10.18) — the observed Antigravity CLI.
  // - `packId` / `managedVersions` / `managedVersionsUnavailable` /
  //   `nextRunBinary` (v7.0) — the version manager. Same trap, and it is worth
  //   restating rather than assuming the list above covers it: this parse is
  //   STRICT, so every field added to the live shape from here to the end of
  //   time must be added to this destructure too. Forgetting one does not
  //   fail loudly - it empties the provider list for v1.0 clients, silently,
  //   because the row fails the parse and the caller filters it out.
  //
  // That trap has already fired once here: the (since removed) auth-aware
  // `enablementMode` / `enablementSource` pair was forgotten on its first pass
  // and caught by a test, exactly as the paragraph above predicts - a row
  // carrying either one did not lose the two fields, it disappeared.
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
    // (v9.1) the per-provider auto-mode judge. The trap above fired a SECOND
    // time on this field: it landed with the `auto` permission mode and was not
    // added here, so any user who set a judge preference made that provider
    // disappear for v1.0 clients. It is `.optional()` on the live shape, which
    // is why it went unnoticed - the row only carries the key once someone
    // actually chooses, so the fault is invisible on a default install.
    //
    // The comment above was not enough to prevent it, and neither were the
    // hand-written per-field fixtures that caught the last one. What guards it
    // now is `provider-schemas-v70-pins.test.ts`'s derived check, which reads
    // the obligation out of the two schemas' key sets instead of a list a human
    // maintains. ADD THE FIELD HERE; do not weaken that test.
    autoJudge: _autoJudge,
    macosRequirement: _macosRequirement,
    // (v10.5) the per-provider native subagent setting.
    nativeSubagents: _nativeSubagents,
    managedLines: _managedLines,
    // (v10.7) whether existing chats follow the selection.
    chatsFollow: _chatsFollow,
    // (v10.8) the native-memory switch and its enforceability.
    nativeMemory: _nativeMemory,
    nativeMemorySupported: _nativeMemorySupported,
    // (v10.10) the model providers hidden from Traycer's pickers.
    hiddenModelProviders: _hiddenModelProviders,
    // (v10.17) which Antigravity table the row projects.
    antigravityCliPicker: _antigravityCliPicker,
    // (v10.18) the observed Antigravity CLI.
    antigravityCli: _antigravityCli,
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
 * Downgrades latest state to tag-exact mutation@2.0 (amp-inclusive, no
 * nativeCapabilities). Used by state-returning mutation 2.1→2.0 bridges.
 */
export function downgradeProviderCliStateToMutationV20(
  state: ProviderCliState | ProviderMutationCliStateV21,
): ProviderMutationCliStateV20 {
  // No destructure-and-cast to strip `nativeCapabilities`:
  // `providerMutationCliStateSchemaV20` is a plain (non-strict) `z.object`, so
  // the parse itself drops every key the frozen shape does not model. That is
  // the same mechanism the v4.0->v3.0 bridge relies on to keep `profiles` off
  // the wire - keep this schema non-strict or unmodeled fields start leaking.
  return providerMutationCliStateSchemaV20.parse(state);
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
