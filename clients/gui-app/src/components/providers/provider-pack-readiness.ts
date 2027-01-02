import type { GuiHarnessId } from "@traycer/protocol/host/index";
import type { OpencodeLine } from "@traycer/protocol/common/opencode-line";
import type {
  ProviderCliCandidate,
  ProviderCliState,
  ProviderManagedLine,
  ProviderManagedVersionsUnavailable,
  ProviderManagedInstallState,
} from "@traycer/protocol/host/provider-schemas";
import { providerPackReasonRetryable } from "@traycer-clients/shared/providers/provider-pack-retry";
import {
  guiHarnessIdToProviderId,
  providerIdToGuiHarnessId,
} from "@/lib/provider-ordering";
import { isOpencodeFamilyHarness } from "@/lib/chat/opencode-line";

/**
 * A provider whose managed (registry-backed) binary pack is not ready to run
 * yet. Modelled on the dictation mic's `DictationPreparingStatus` because the
 * UX decision is the same one: the affordance is GATED and labelled, never
 * hidden and never offered-then-failed.
 *
 * `percent` is 0..100 while bytes are moving and null when there is no
 * progress to report - a queued pack has seen no bytes, and a pack whose
 * download a live sibling host owns is genuinely in progress with no
 * observable byte count. A null percent means an indeterminate indicator, not
 * a zero.
 */
export interface ProviderPackPreparing {
  readonly kind: "downloading" | "error";
  /** 0..100, or null when there is no meaningful progress to show. */
  readonly percent: number | null;
  /** Epoch ms of the next automatic retry, or null when none is scheduled. */
  readonly retryAtMs: number | null;
  /** Why the install is stuck. Null on the `downloading` arm. */
  readonly reason:
    | Extract<ProviderManagedInstallState, { status: "error" }>["reason"]
    | null;
  /**
   * True when the host would still SPAWN something for this provider right
   * now - a bundled, PATH-discovered or custom candidate reporting
   * `available`. It decides whether this state GATES or merely INFORMS, and it
   * is the difference between a pack that is downloading and a provider that
   * cannot run: those are not the same fact, and reading the second off the
   * first is what dimmed every provider on a host with perfectly good bundled
   * bytes.
   */
  readonly fallbackRunnable: boolean;
  readonly retryUnavailable?: boolean;
  readonly trustCause?: ProviderManagedVersionsUnavailable["reason"] | "pack";
}

function selectedExternalCandidate(
  provider: ProviderCliState,
): ProviderCliCandidate | undefined {
  const selected = provider.selected;
  if (selected.kind === "bundled") return undefined;
  return provider.candidates.find((candidate) =>
    selected.kind === "path"
      ? candidate.kind === "path"
      : candidate.kind === "custom" && candidate.path === selected.path,
  );
}

function candidateOpencodeLine(
  candidate: ProviderCliCandidate,
): OpencodeLine | null {
  if (!candidate.available || candidate.versionPending) return null;
  const major = candidate.version?.match(
    /^v?([12])\.\d+\.\d+(?:[-+].*)?$/,
  )?.[1];
  if (major === "1") return 1;
  if (major === "2") return 2;
  return null;
}

/**
 * Mirrors the host's `resolveNewChatOpencodeLine` in
 * `domain/providers/opencode-line-default.ts`: the destination's saved
 * OpenCode selection names every sibling's line, and plain Managed means 2
 * for this client. A pending or unknown external version proves no line.
 * Sandbox creates carry this result so launch uses the line readiness checked.
 */
export function newChatOpencodeLineFromProviders(
  providers: ReadonlyArray<ProviderCliState>,
): OpencodeLine | null {
  const provider = providers.find((row) => row.providerId === "opencode");
  if (provider === undefined || provider.availabilityPending) return null;
  if (provider.selected.kind === "bundled") return provider.selected.line ?? 2;
  const candidate = selectedExternalCandidate(provider);
  if (candidate?.versionPending) return null;
  if (candidate === undefined || !candidate.available) return 2;
  return candidateOpencodeLine(candidate);
}

/**
 * Positive launch proof for sandbox sends. OpenCode-family callers require
 * OpenCode's per-line pack state, and missing state means keep preparing.
 * The host's `opencode-binary-guard.ts`
 * `resolveOpencodeLine1Launch` (99-151) reads each sibling's own external
 * selection; `resolveOpencodeLine2SiblingLaunch` (207-220) forces Managed 2.
 * OpenCode's external selection chooses a sibling's new-chat line but cannot
 * prove that sibling's engine runnable. Never use the legacy line-1 pack.
 */
export function providerPackPreparingForSandboxAgent(
  harnessId: GuiHarnessId,
  providers: ReadonlyArray<ProviderCliState>,
  opencodeLine: OpencodeLine | null,
): ProviderPackPreparing | null {
  const providerId = guiHarnessIdToProviderId(harnessId);
  const provider = providers.find((row) => row.providerId === providerId);
  if (!isOpencodeFamilyHarness(harnessId))
    return sandboxProviderPackPreparing(provider);
  const engine = providers.find((row) => row.providerId === "opencode");
  const externalProvider =
    harnessId === "opencode" || opencodeLine === 1 ? provider : undefined;
  if (
    opencodeLine === null ||
    engine?.availabilityPending ||
    externalProvider?.availabilityPending
  )
    return SANDBOX_AGENT_WAITING;
  return sandboxOpencodePackPreparing(engine, externalProvider, opencodeLine);
}

/**
 * Ordinary CLI harnesses prove their executable in their own availability
 * probe (for example ClaudeAdapter.isAvailable). A candidate's version is
 * display metadata, not launch proof; its probe may time out indefinitely.
 * Older hosts and unmanaged providers also have no managed-pack state. Keep
 * explicit setup blockers unless a runnable candidate supplies the fallback,
 * then let the caller require the harness's settled availability.
 */
function sandboxProviderPackPreparing(
  provider: ProviderCliState | undefined,
): ProviderPackPreparing | null {
  if (provider === undefined) return null;
  if (provider.availabilityPending) return SANDBOX_AGENT_WAITING;
  const preparing = providerPackPreparingForProvider(provider);
  return preparing !== null && providerPackBlocksExecution(preparing)
    ? preparing
    : null;
}

const SANDBOX_AGENT_WAITING: ProviderPackPreparing = {
  kind: "downloading",
  percent: null,
  retryAtMs: null,
  reason: null,
  fallbackRunnable: false,
};

/** Managed line proof and external-version proof must describe the same engine. */
function sandboxOpencodePackPreparing(
  provider: ProviderCliState | undefined,
  externalProvider: ProviderCliState | undefined,
  opencodeLine: OpencodeLine,
): ProviderPackPreparing | null {
  const external =
    externalProvider === undefined
      ? undefined
      : selectedExternalCandidate(externalProvider);
  if (external?.versionPending) return SANDBOX_AGENT_WAITING;
  if (external?.available) {
    const externalLine = candidateOpencodeLine(external);
    if (externalLine === null) return SANDBOX_AGENT_WAITING;
    if (externalLine === opencodeLine) return null;
    // Only line 1 substitutes Managed 1 for an external v2. The line-2
    // engine refuses a selected external v1 instead of falling back.
    if (opencodeLine === 2) return SANDBOX_AGENT_WAITING;
  }
  const managedLine = provider?.managedLines?.find(
    (entry) => entry.line === opencodeLine,
  );
  return sandboxManagedLinePreparing(managedLine);
}

/** The managed pack and its own candidate must both prove launch readiness. */
function sandboxManagedLinePreparing(
  managedLine: ProviderManagedLine | undefined,
): ProviderPackPreparing | null {
  if (managedLine?.candidate.versionPending) return SANDBOX_AGENT_WAITING;
  if (
    managedLine?.managedInstallState?.status === "installed" &&
    !managedLine.candidate.available
  )
    return SANDBOX_AGENT_WAITING;
  return sandboxPackPreparingFromState(managedLine);
}

/** Missing managed OpenCode line proof is waiting, never successful setup. */
function sandboxPackPreparingFromState(
  line: ProviderManagedLine | undefined,
): ProviderPackPreparing | null {
  const state = line?.managedInstallState;
  if (state?.status === "installed") return null;
  if (state?.status === "error" && line !== undefined) {
    return packProgress(state, false, line);
  }
  return state?.status === "downloading"
    ? { ...SANDBOX_AGENT_WAITING, percent: state.percent }
    : SANDBOX_AGENT_WAITING;
}

/**
 * Does the resolver have anything to spawn for this provider without the
 * managed pack? Mirrors `resolveProviderCli`'s own precedence (custom →
 * managed → PATH → bundled): it only reports `preparing` when EVERY tier
 * missed, so a client that gates on the managed tier alone is stricter than
 * the host it is speaking for.
 *
 * The legacy pack-status projection below counts `availabilityPending` as
 * runnable. Sandbox sends use positive launch proof above. The pending flag
 * means the shell-env PATH probe has not settled, so `candidates` under-reports; the EXECUTE path
 * awaits that same probe before it decides, which means a PATH binary this
 * list has not seen yet is one the host would happily spawn. Gating on the
 * unsettled snapshot would dim a working provider for a poll tick; not gating
 * costs at worst one bounced turn on a host that has nothing, and the host's
 * typed `preparing` error is the backstop for exactly that.
 *
 * An available PATH candidate is a fallback even for closure packs.
 */
function providerHasRunnableFallback(provider: ProviderCliState): boolean {
  if (provider.availabilityPending) return true;
  return provider.candidates.some((candidate) => candidate.available);
}

function selectedExternalCandidateRunnable(
  provider: ProviderCliState,
): boolean {
  const selected = provider.selected;
  if (selected.kind === "bundled") return false;
  // A PATH probe that has not settled cannot yet rule out the selected binary.
  if (selected.kind === "path" && provider.availabilityPending) return true;
  return provider.candidates.some(
    (candidate) =>
      candidate.available &&
      (selected.kind === "path"
        ? candidate.kind === "path"
        : candidate.kind === "custom" && candidate.path === selected.path),
  );
}

/**
 * The single mapping from a provider row to "is there a managed-pack state
 * worth saying anything about".
 *
 * `null` (an old host, an unmanaged store, or a provider the staged rollout
 * has not cut over) and `installed` and `absent` all mean NOTHING TO REPORT,
 * and the three for genuinely different reasons that happen to share an
 * answer:
 *
 * - `null`/`absent` - this host has no managed-pack opinion about the
 *   provider, so the existing `available`-flag rendering on the bundled
 *   candidate stays authoritative, exactly as it did before the registry. A
 *   provider still shipping bundled bytes runs fine with `absent`; gating on
 *   it would break every provider on every pre-cutover host.
 * - `installed` - the pack is present and verified.
 *
 * Only `downloading` and `error` produce a state, and producing one is NOT the
 * same as gating - `providerPackBlocksExecution` owns that question and reads
 * `fallbackRunnable`. Takes the whole provider row rather than just
 * `managedInstallState` for exactly that reason: the row is the only place the
 * fallback candidates live, and a caller holding the state alone cannot answer
 * the question that matters.
 * OpenCode's managed fallbacks use that line's state and candidate; the
 * legacy provider-level candidate describes line 1 and cannot make line 2
 * runnable. Line 1 retains its PATH fallback; line 2 runs from its managed
 * pack. A runnable external selection keeps precedence; a missing one falls
 * back to the managed line.
 *
 * The host resolver remains the authoritative backstop throughout (it throws a
 * typed `preparing` outcome); this is UX, so it fails OPEN - an unrecognized
 * future arm leaves the affordance enabled and lets the host have the final
 * word, rather than locking a user out of a provider the host would happily
 * spawn.
 */
export function providerPackPreparingForProvider(
  provider: ProviderCliState,
): ProviderPackPreparing | null {
  const managedLine =
    provider.providerId === "opencode" &&
    provider.managedLines !== undefined &&
    !selectedExternalCandidateRunnable(provider)
      ? provider.managedLines.find(
          (entry) =>
            entry.line ===
            (provider.selected.kind === "bundled"
              ? (provider.selected.line ?? 2)
              : 2),
        )
      : undefined;
  const state =
    managedLine === undefined
      ? provider.managedInstallState
      : managedLine.managedInstallState;
  if (state === null || state === undefined) return null;
  const fallbackRunnable =
    managedLine === undefined
      ? providerHasRunnableFallback(provider)
      : managedLine.candidate.available ||
        (managedLine.line === 1 &&
          (provider.availabilityPending ||
            provider.candidates.some(
              (candidate) => candidate.kind === "path" && candidate.available,
            )));
  return packProgress(state, fallbackRunnable, managedLine ?? provider);
}

// A version list requires a verified keyring and a running installer. Older
// hosts can omit both fields. Never borrow an adjacent line's explanation.
export function packTrustCause(
  row: ProviderCliState | ProviderManagedLine,
): ProviderPackPreparing["trustCause"] {
  return (
    row.managedVersionsUnavailable?.reason ??
    (row.managedVersions ? "pack" : undefined)
  );
}

// A manual update checks every pack the provider owns. Its top-level slot
// describes line 1, even when the second OpenCode line failed.
export function providerUpdateSlot(
  providers: readonly ProviderCliState[] | undefined,
  providerId: ProviderCliState["providerId"] | null,
) {
  const provider = providers?.find(
    (candidate) => candidate.providerId === providerId,
  );
  if (
    !provider ||
    provider.managedInstallState?.status === "downloading" ||
    provider.managedInstallState?.status === "error"
  )
    return provider;
  const engine =
    provider.providerId === "opencode"
      ? provider
      : providers?.find(
          (row) =>
            row.providerId === "opencode" &&
            typeof row.packId === "string" &&
            row.packId === provider.packId,
        );
  return (
    engine?.managedLines?.find(
      (line) => line.line === 2 && line.managedInstallState?.status === "error",
    ) ?? provider
  );
}

function packProgress(
  state: ProviderManagedInstallState,
  fallbackRunnable: boolean,
  row: ProviderCliState | ProviderManagedLine,
): ProviderPackPreparing | null {
  if (state.status === "downloading") {
    return {
      kind: "downloading",
      percent: state.percent,
      retryAtMs: null,
      reason: null,
      fallbackRunnable,
    };
  }
  if (state.status === "error") {
    return {
      kind: "error",
      percent: null,
      retryAtMs: state.retryAtMs,
      reason: state.reason,
      ...(state.reason === "trust-unavailable"
        ? { trustCause: packTrustCause(row) }
        : {}),
      fallbackRunnable,
    };
  }
  return null;
}

/**
 * Whether this state must DISABLE the affordance, as opposed to only labelling
 * it. The one predicate every gating surface asks, so the composer, the picker
 * rail, the terminal launcher and the Sign-in button cannot disagree about
 * what "preparing" costs the user.
 *
 * A pack that is downloading while a runnable binary sits on disk blocks
 * nothing: the host resolves the fallback and the turn runs. Only a provider
 * with nowhere to fall back to is genuinely unavailable, which is the case the
 * whole gated-and-labelled design was built for.
 */
export function providerPackBlocksExecution(
  preparing: ProviderPackPreparing,
): boolean {
  return !preparing.fallbackRunnable;
}

/**
 * Preparing state per harness id, for the surfaces that hold a provider list
 * (picker rail, composer gates). Providers that are ready simply have no
 * entry, so a `.get()` miss is the common, cheap "not gated" answer.
 * A bound chat keeps its own OpenCode line even when the new-chat selection
 * changes. Other surfaces pass `null` to follow the provider selection.
 */
export function providerPackPreparingByHarnessId(
  providers: ReadonlyArray<ProviderCliState>,
  opencodeLine: OpencodeLine | null,
): ReadonlyMap<GuiHarnessId, ProviderPackPreparing> {
  const entries = new Map<GuiHarnessId, ProviderPackPreparing>();
  for (const provider of providers) {
    const preparing = providerPackPreparingForProvider(
      provider.providerId === "opencode" &&
        provider.managedLines !== undefined &&
        opencodeLine !== null &&
        !selectedExternalCandidateRunnable(provider)
        ? { ...provider, selected: { kind: "bundled", line: opencodeLine } }
        : provider,
    );
    if (preparing === null) continue;
    entries.set(providerIdToGuiHarnessId(provider.providerId), preparing);
  }
  return entries;
}

/**
 * The label every gated surface shows. One function so the picker tooltip,
 * the composer's blocked-submit hint and the terminal launcher cannot drift
 * into three different phrasings of the same state.
 *
 * Deliberately mirrors the dictation mic's `preparingLabel`: a percentage when
 * one is known, an honest indeterminate phrase when it is not, and a distinct
 * line for the failed case so a stuck install never reads as a slow one.
 *
 * A NON-BLOCKING state gets its own voice rather than a softened version of
 * the blocking one. "Claude Code setup failed" in front of a user whose Claude
 * Code is running fine from PATH is simply false, and "Preparing…" on a
 * provider they can use right now reads as a wait they do not have. The
 * fallback label describes the managed copy's update, not the provider's
 * readiness: that is the one subject the status cell owns.
 */
export function providerPackPreparingLabel(
  preparing: ProviderPackPreparing,
  providerLabel: string,
): string {
  if (!providerPackBlocksExecution(preparing)) {
    if (preparing.kind === "error") {
      return `${providerLabel} update failed - ${providerPackErrorDetail(preparing.reason, preparing.trustCause)}`;
    }
    return `Updating ${providerLabel} in background`;
  }
  if (preparing.kind === "error") {
    return `${providerLabel} setup failed - ${providerPackErrorDetail(preparing.reason, preparing.trustCause)}`;
  }
  if (preparing.percent !== null) {
    return `Preparing ${providerLabel}… ${preparing.percent}%`;
  }
  return `Preparing ${providerLabel}…`;
}

/**
 * {@link providerPackPreparingLabel} for a send that is not beside the agent
 * picker: after a failed install it also says how to go on.
 */
export function providerPackSendOffReason(
  preparing: ProviderPackPreparing,
  providerLabel: string,
): string {
  const label = providerPackPreparingLabel(preparing, providerLabel);
  if (preparing.kind !== "error") return label;
  return providerPackRetryable(preparing)
    ? `${label} In the agent picker, click ${providerLabel} to retry or pick another agent.`
    : `${label} You can also pick another agent.`;
}

/** Short copy for the picker rail, where there is no room for a full sentence. */
export function providerPackPreparingShortLabel(
  preparing: ProviderPackPreparing,
): string {
  const blocking = providerPackBlocksExecution(preparing);
  if (preparing.kind === "error") {
    const status = blocking ? "Setup failed" : "Update failed";
    return `${status} - ${providerPackErrorDetail(preparing.reason, preparing.trustCause)}`;
  }
  if (!blocking) return "Updating in background";
  if (preparing.percent !== null) return `Preparing… ${preparing.percent}%`;
  return "Preparing…";
}

/**
 * Whether a failed pack's surface may OFFER a retry, as opposed to only
 * describing the failure. The allow-list and its reasoning live with
 * `providerPackReasonRetryable` in `clients/shared`, which the CLI reads too.
 */
export function providerPackRetryable(
  preparing: ProviderPackPreparing,
): boolean {
  if (
    preparing.retryUnavailable ||
    preparing.kind !== "error" ||
    preparing.reason === null
  )
    return false;
  return providerPackReasonRetryable(preparing.reason);
}

/**
 * Exported for the Settings CLI-candidates section, which is the screen every
 * other surface's recovery copy points a stuck user AT. The rail and the
 * composer have room for a phrase, so they take the assembled labels above;
 * Settings has room for the sentence, and until now it showed the shortest
 * string in this module - a bare "Setup failed" - on the one screen where the
 * reason was the entire point of arriving.
 */
export function providerPackErrorDetail(
  reason: ProviderPackPreparing["reason"],
  trustCause: ProviderPackPreparing["trustCause"],
): string {
  switch (reason) {
    case "disk-full":
      return "not enough disk space. Free some space, then retry.";
    case "network":
      return "the download could not be reached. Retry when you're back online.";
    case "verification":
      return "the downloaded files failed verification. Retry to fetch them again.";
    case "live-owner-stalled":
      // Not a network failure and not the user's to fix: another Traycer
      // process sharing this store owns the download and stopped making
      // progress, so this one stopped waiting behind it. Naming the sibling is
      // the whole value of the reason - "check your connection" would send the
      // user after something that is working fine. The copy offers the retry
      // (this IS a retryable reason, with a real `retryAtMs`) without promising
      // a moment: the backoff makes an automatic attempt eligible again, it
      // does not schedule one.
      //
      // "using this Traycer folder", not "on this device". The lease record
      // carries pid and process-start identity and NO machine identity, so
      // nothing here knows where the sibling runs - and in the one topology
      // that makes this reason common (a `~/.traycer` shared across machines)
      // "on this device" is flatly false. See the host's matching arm and
      // docs/provider-pack-store-support-boundary.md.
      return "another Traycer process using this Traycer folder stopped making progress on the download. Retry to pick it up here.";
    case "unrepairable":
      // The one terminal reason. Re-downloading fetches the byte-identical
      // blob and fails in the same place, fleet-wide, so this copy must not
      // send the user back to an action that cannot work - it names the one
      // thing that can (a new release) and the one move they own (a PATH or
      // custom install they point Traycer at).
      return "this build is defective and reinstalling cannot fix it. A corrected version has to be published - until then, install the CLI yourself and select it in Settings → Providers.";
    case "local-storage-mismatch":
      // The third non-retryable reason, and the only one that is about the
      // user's machine rather than about Traycer. An archive that passed its
      // signed digest on arrival read back different, twice, the second time
      // against a freshly downloaded copy - so the host has stopped refetching
      // and this copy must not offer the click that would resume it. Named as
      // a disk problem because that is the only thing the user can act on.
      return "this device stored the download and read it back changed. Check the disk for errors - until then, install the CLI yourself and select it in Settings → Providers.";
    case "trust-unavailable":
      switch (trustCause) {
        case "registry-unreachable":
          return "this device could not verify the provider registry's signing keys, so managed downloads are unavailable here. Traycer re-checks periodically; restarting Traycer checks straight away. A CLI you install yourself keeps working in the meantime.";
        case "registry-unconfigured":
          return "This build has no provider registry configured, so there are no versions to manage. Waiting will not change it.";
        case "registry-not-yet-checked":
          return "Traycer has not finished checking the provider registry yet. This should resolve on its own in a moment.";
        // With a verified keyring, trust-unavailable describes the pack.
        // A key rotation can also hide the previous installer.
        case "install-manager-unavailable":
        case "pack":
          return "Traycer could not verify the available versions of this provider.";
        default:
          return "Traycer could not verify this provider download.";
      }
    default:
      return "retry to try again.";
  }
}

/** New bot follows the product the person picked, including its engine when
 * that product shares OpenCode. A sibling's top-level slot describes line 1. */
export interface NewBotPack {
  readonly installedVersion?: string;
  readonly pack: string | null;
  readonly line: OpencodeLine | null;
  readonly preparing: ProviderPackPreparing | null;
  readonly pending: boolean;
}

const DISCOVERING: NewBotPack = {
  pack: null,
  line: null,
  preparing: null,
  pending: true,
};

// The host can resolve a custom binary during a catalog read even when
// providers.list has no display version (notably with OpenCode disabled).
// Require fresh harness and model answers without naming a line or Retry.
function needsHostCatalog(engine: ProviderCliState) {
  if (engine.availabilityPending || engine.selected.kind === "bundled")
    return false;
  const candidate = selectedExternalCandidate(engine);
  if (candidate?.versionPending && engine.enabled) return false;
  if (!candidate?.available) return engine.selected.kind === "custom";
  return candidateOpencodeLine(candidate) === null;
}

/** Until the engine is known, avoid warming the implicit default slot. */
export function discoveringPackLine(
  pack: NewBotPack | null,
  harnessId: GuiHarnessId,
) {
  return (
    pack?.line === null && pack.pending && isOpencodeFamilyHarness(harnessId)
  );
}

export function newBotPack(
  harness: GuiHarnessId,
  providers: readonly ProviderCliState[] | undefined,
  chatLine: OpencodeLine | null,
): NewBotPack | null {
  const family = isOpencodeFamilyHarness(harness);
  if (!family && harness !== "pi" && harness !== "copilot") return null;
  if (!providers) return DISCOVERING;
  const product = providers.find((row) => row.providerId === harness);
  if (!product?.enabled) return null;
  if (!family) return selectedPack(product, undefined);
  const engine = providers.find((row) => row.providerId === "opencode");
  // Older peers have no line-specific proof. Keep the existing gate there.
  if (!engine?.managedLines) return null;
  if (chatLine === null && needsHostCatalog(engine))
    return { ...DISCOVERING, pending: false };
  const line = chatLine ?? newChatOpencodeLineFromProviders(providers);
  if (line === null) return DISCOVERING;
  const managed = engine.managedLines.find((entry) => entry.line === line);
  if (!managed) return DISCOVERING;
  return selectedPack(product, managed);
}
function hasNewBotFallback(
  product: ProviderCliState,
  managed: ProviderManagedLine | undefined,
) {
  if (!managed) return product.candidates.some((c) => c.available);
  const line = managed.line;
  const external = selectedExternalCandidate(product);
  return (
    managed.candidate.available ||
    ((line === 1 || product.providerId === "opencode") &&
      external !== undefined &&
      candidateOpencodeLine(external) === line) ||
    (line === 1 &&
      product.candidates.some(
        (c) => c.kind === "path" && candidateOpencodeLine(c) === line,
      ))
  );
}
function managedVersion(
  product: ProviderCliState,
  state: ProviderManagedInstallState,
) {
  return state.status === "installed" &&
    state.version &&
    product.selected.kind === "bundled"
    ? { installedVersion: state.version }
    : {};
}
function selectedPack(
  product: ProviderCliState,
  managed: ProviderManagedLine | undefined,
): NewBotPack | null {
  const state = managed
    ? managed.managedInstallState
    : product.managedInstallState;
  const line = managed?.line ?? null;
  const pack = managed
    ? (managed.packId ?? (line === 2 ? "opencode2" : "opencode"))
    : (product.packId ?? product.providerId);
  const fallback = hasNewBotFallback(product, managed);
  if (
    !fallback &&
    product.availabilityPending &&
    (!state || state.status === "absent")
  )
    return DISCOVERING;
  if (!state || state.status === "absent") return null;
  const preparing = packProgress(state, fallback, managed ?? product);
  return {
    pack,
    line,
    ...managedVersion(product, state),
    preparing,
    pending: preparing !== null && providerPackBlocksExecution(preparing),
  };
}

// A click on a failed rail entry retries it without first selecting it.
// Derive both the label and the retry filter from the clicked product.
export function newBotRail(
  providers: readonly ProviderCliState[],
  filteredRetry: boolean,
  chatLine: OpencodeLine | null,
) {
  const rows = new Map(providerPackPreparingByHarnessId(providers, chatLine));
  const targets = new Map<GuiHarnessId, string | null>();
  for (const product of providers) {
    const id = providerIdToGuiHarnessId(product.providerId);
    const choice = newBotPack(id, providers, chatLine);
    if (!choice) {
      // A line-specific host may explicitly have no managed line installed.
      // Its top-level state still describes line 1 and cannot offer Retry.
      if (
        isOpencodeFamilyHarness(id) &&
        providers.some(
          (row) =>
            row.providerId === "opencode" && row.managedLines !== undefined,
        )
      ) {
        rows.delete(id);
        targets.set(id, null);
      }
      continue;
    }
    const status = choice.preparing;
    const target = filteredRetry ? choice.pack : null;
    targets.set(id, target);
    if (!status) rows.delete(id);
    else rows.set(id, target ? status : { ...status, retryUnavailable: true });
  }
  return { rows, targets };
}
