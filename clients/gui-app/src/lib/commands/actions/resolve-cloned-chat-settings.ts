import {
  providerSupportsManagedProfiles,
  profileBindingsEqual,
  type ProfileBinding,
  resolveInheritedProfile,
} from "@traycer/protocol/host/provider-profile-inheritance";
import type { SpendScopeKey } from "@traycer/protocol/host/provider-credential-home-schemas";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { QueryClient } from "@tanstack/react-query";
import type { ResponseOfMethod } from "@traycer-clients/shared/host-transport/host-messenger";
import type { ChatRunSettings } from "@traycer/protocol/host/agent/gui/subscribe";
import { AMBIENT_PROFILE_ID_SENTINEL } from "@traycer/protocol/host/agent/shared";
import type {
  GuiHarnessId,
  HostRpcRegistry,
} from "@traycer/protocol/host/index";
import type {
  ProviderId,
  ProviderLocalSignIn,
  ProviderProfile,
} from "@traycer/protocol/host/provider-schemas";
import { getNegotiatedHostMethodVersion } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { providerCliIdForHarness } from "@/lib/provider-ordering";
import {
  namedTraycerAccount,
  settingsForComputer,
} from "@/lib/traycer-accounts/traycer-accounts";
import { knownHarnessId } from "@/lib/chat/sender-display";
import { hostQueryKeys } from "@/lib/query-keys";
import {
  readVerifiedModelCatalog,
  type ModelCatalogViewer,
} from "@/lib/query/model-catalog-evidence";
import { installedAccountPreferences } from "@/lib/persist/preference-storage";
import {
  globalLastRunSettingsAreHostOwned,
  selectGlobalLastRunSettings,
  useComposerRunSettingsStore,
} from "@/stores/composer/composer-run-settings-store";
import { useAuthStore } from "@/stores/auth/auth-store";
import { currentViewerGeneration } from "@/stores/auth/viewer-generation";
import {
  readHostOwnLastModel,
  readHostOwnLastProfile,
} from "@/stores/composer/composer-harness-memory-store";
import {
  removedProfilesForProvider,
  resolvedProfileRow,
  type RemovedProviderProfile,
} from "@/components/providers/provider-profile-model";
import { pickDefaultModel } from "@traycer/protocol/host/agent/gui/model-slug-resolution";
import {
  autoModeOfferableHere,
  composerOffersPermissionMode,
  type HarnessOption,
  type PermissionMode,
} from "@/components/home/data/landing-options";
import {
  ALL_PERMISSION_MODES,
  toSelectablePermissionMode,
} from "@traycer/protocol/persistence/epic/foundation";
import {
  cloneReadDeadline,
  type CloneReadDeadline,
  type ReadCloneHostSettings,
} from "@/lib/commands/actions/clone-settings-read";

/**
 * The source chat's run settings as a clone's settings-only retry found them.
 *
 * `live` only when they are the answer to the read this clone itself sent the
 * source computer after the click. Everything else - an open or retained
 * session's tuple, a cached answer of any age, a frozen document tuple - may
 * predate a change the person has made since.
 */
export interface CloneRetryTuple {
  readonly settings: ChatRunSettings;
  readonly live: boolean;
}

interface ResolvedClonedChatSettings {
  readonly status: "ready";
  /** `null` when the target's catalog answered without the tuple's harness:
   *  a tuple it cannot run is not sent, and the clone takes its defaults. */
  readonly settings: ChatRunSettings | null;
  /** The source's account is provably not on the target and the clone runs
   *  on the target's Terminal sign-in instead. */
  readonly fallenBackToAmbient: boolean;
}

/**
 * The target's matching harness runs no mode at or below the level the source
 * ran its mode at, so there is no tuple to create with.
 *
 * A REFUSAL rather than a further clamp, and the reason is the one-way rule: a
 * clone is never created with more permission than its source had. When
 * nothing at or below is left, the only remaining tuples would grant the clone
 * more than the person granted the chat they are cloning.
 */
export interface ClonedChatPermissionModeUnsupported {
  readonly status: "permission-mode-unsupported";
  readonly harnessId: string;
  /** The modes at or below the source's, the source's first - what the
   *  message names. */
  readonly attemptedModes: ReadonlyArray<PermissionMode>;
}

/** The source names the Traycer account that pays, and the target reads none
 *  or runs no Traycer: a clone there would be charged to another. */
interface ClonedChatAccountUnsupported {
  readonly status: "account-unsupported";
}

export type ClonedChatSettingsResolution =
  | ResolvedClonedChatSettings
  | ClonedChatPermissionModeUnsupported
  | ClonedChatAccountUnsupported;

type ProvidersListAnswer = ResponseOfMethod<HostRpcRegistry, "providers.list">;

/**
 * The target's harness catalog and account lists, asked together the moment
 * the retry starts, under one deadline, so they run beside whatever is still
 * being asked of the source. `null` for each that was not asked or did not
 * answer.
 */
export interface CloneTargetReads {
  readonly catalog: Promise<ReadonlyArray<HarnessOption> | null>;
  readonly providers: Promise<ProvidersListAnswer | null>;
}

/** Starts {@link CloneTargetReads} on `client`, or answers nothing for a
 *  target this window cannot address. */
export function startCloneTargetReads(input: {
  readonly client: HostClient<HostRpcRegistry> | null;
  readonly hostId: string;
  readonly readCloneHostSettings: ReadCloneHostSettings;
  readonly cancel: AbortSignal;
}): CloneTargetReads {
  const { client, hostId, readCloneHostSettings, cancel } = input;
  if (client === null)
    return { catalog: Promise.resolve(null), providers: Promise.resolve(null) };
  const deadline = cloneReadDeadline(cancel);
  return {
    catalog: readCloneHostSettings({
      client,
      hostId,
      method: "agent.gui.listHarnesses",
      params: {},
      deadline,
    }).then((response) => response?.harnesses ?? null),
    providers: readCloneHostSettings({
      client,
      hostId,
      method: "providers.list",
      params: { native: null },
      deadline,
    }),
  };
}

// The wire array's ambient row keys itself by the literal "ambient" sentinel;
// every run/session-level profileId (chat settings included) uses `null` for
// the same concept. Mirrors `rate-limit-popover.tsx`'s identical mapping.
function normalizedProfileId(profile: ProviderProfile): string | null {
  return profile.kind === "ambient" ? null : profile.profileId;
}

interface ResolveClonedChatSettingsInput {
  readonly tuple: CloneRetryTuple;
  /** The computer the tuple was read from: its negotiated catalog line says
   *  what it ran a retired permission mode as. */
  readonly sourceHostId: string;
  /** The source chat's computer, asked to identify its account; `null` when
   *  the directory cannot address it. */
  readonly sourceClient: HostClient<HostRpcRegistry> | null;
  /** The clone's one deadline for reads from the source, started at the
   *  click. Nothing new is asked of the source once it has ended. */
  readonly sourceReadDeadline: CloneReadDeadline;
  readonly readCloneHostSettings: ReadCloneHostSettings;
  readonly targetHostId: string;
  readonly targetReads: CloneTargetReads;
  /** The account the target itself last ran this harness on, `null` when it
   *  remembers none. */
  readonly targetRememberedProfile: RememberedProfile | null;
  readonly cancel: AbortSignal;
}

interface RememberedProfile {
  readonly profileId: string | null;
}

/**
 * The retry's tuple as the TARGET can run it. Never rejects and never stops
 * for a login; the permission mode can refuse (see
 * {@link ClonedChatPermissionModeUnsupported}), and so can the Traycer
 * account that pays ({@link ClonedChatAccountUnsupported}).
 *
 * Harness, model and reasoning effort carry as read, unless the target's
 * catalog answers without that harness: then nothing is sent and the clone
 * takes the target's defaults, which pay with no account the tuple names. The account and the permission mode are each
 * resolved against the target from what its reads answer within the budget,
 * and a read that does not answer narrows the result rather than dropping
 * the tuple.
 */
export async function resolveClonedChatSettings(
  input: ResolveClonedChatSettingsInput,
): Promise<ClonedChatSettingsResolution> {
  const { settings } = input.tuple;
  const managedProvider = managedProviderOf(settings);
  // Start identifying a named account while the target reads are in flight.
  const sourceList = sourceProviderList(input, managedProvider);
  const harnesses = await input.targetReads.catalog;
  const targetRow =
    harnesses?.find((harness) => harness.id === settings.harnessId) ?? null;
  if (harnesses !== null && targetRow === null)
    return namedTraycerAccount(settings) === null
      ? { status: "ready", settings: null, fallenBackToAmbient: false }
      : { status: "account-unsupported" };
  const clamped = permissionModeForTarget({
    tuple: input.tuple,
    sourceHostId: input.sourceHostId,
    targetHostId: input.targetHostId,
    targetRow,
  });
  if ("status" in clamped) return clamped;
  if (namedTraycerAccount(clamped) !== null)
    return settingsForComputer(clamped, input.targetHostId) === clamped
      ? { status: "ready", settings: clamped, fallenBackToAmbient: false }
      : { status: "account-unsupported" };
  // Terminal and harnesses without managed accounts need no account match.
  if (managedProvider === null)
    return {
      status: "ready",
      settings: settingsForProfile(clamped, null, undefined),
      fallenBackToAmbient: false,
    };

  const targetProviders = await input.targetReads.providers;
  return accountForRetry({
    settings: clamped,
    targetList:
      targetProviders === null
        ? null
        : providerListOf(targetProviders, managedProvider),
    sourceList: targetProviders === null ? null : await sourceList,
    remembered: input.targetRememberedProfile,
  });
}

/** A listing can name a harness. The model and account come from the target. */
export async function resolveListedCloneSettings(input: {
  readonly harnessSummary: string;
  readonly queryClient: QueryClient;
  readonly viewer: ModelCatalogViewer;
  readonly targetHostId: string;
  readonly targetClient: HostClient<HostRpcRegistry> | null;
  readonly targetReads: CloneTargetReads;
}): Promise<ChatRunSettings | null> {
  const harnessId = knownHarnessId(input.harnessSummary);
  if (harnessId === null) return null;
  const { queryClient, targetHostId, targetReads, viewer } = input;
  const harness = (await targetReads.catalog)?.find(
    (row) => row.id === harnessId && row.available,
  );
  if (harness === undefined) return null;

  // The listing has no grant to inherit. Only use the lowest mode this
  // version of the target can offer for a new chat.
  const knowsAuto = knowsAutoModeOn(targetHostId);
  const permissionMode = runsAs("supervised", knowsAuto);
  if (
    !composerOffersPermissionMode(
      harness.supportedPermissionModes,
      permissionMode,
      knowsAuto,
    )
  )
    return null;

  const account = await eligibleListedAccount({
    targetHostId,
    harnessId,
    targetReads,
    viewer,
  });
  if (account === null) return null;
  const model = readListedCloneModel({
    queryClient,
    targetHostId,
    targetClient: input.targetClient,
    harnessId,
    account,
    viewer,
  });
  if (model === null) return null;
  return {
    harnessId,
    model,
    permissionMode,
    profileId: account.profileId,
    profileBinding: account.profileBinding,
    reasoningEffort: null,
    serviceTier: null,
    agentMode: "regular",
    ultracode: false,
  };
}

function viewerOwnsClonePreferences(viewer: ModelCatalogViewer): boolean {
  return (
    installedAccountPreferences() === viewer.userId &&
    useAuthStore.getState().contextMetadata?.userId === viewer.userId &&
    currentViewerGeneration() === viewer.generation
  );
}

async function eligibleListedAccount(input: {
  readonly targetHostId: string;
  readonly harnessId: GuiHarnessId;
  readonly targetReads: CloneTargetReads;
  readonly viewer: ModelCatalogViewer;
}): Promise<CloneTargetAccount | null> {
  const { targetHostId, harnessId, targetReads, viewer } = input;
  const provider = managedProviderForHarness(harnessId);
  if (provider === null)
    return {
      profileId: null,
      profileBinding: undefined,
      fallenBackToAmbient: false,
    };
  const profiles = await targetReads.providers;
  if (
    !profiles?.providers.some(
      (row) => row.providerId === provider && row.enabled,
    )
  )
    return null;
  return accountOnTarget({
    targetList: providerListOf(profiles, provider),
    sourceKey: null,
    remembered: viewerOwnsClonePreferences(viewer)
      ? readHostOwnLastProfile(targetHostId, harnessId)
      : null,
    requireSignedInTerminal: true,
  });
}

function readListedCloneModel(input: {
  readonly queryClient: QueryClient;
  readonly targetHostId: string;
  readonly targetClient: HostClient<HostRpcRegistry> | null;
  readonly harnessId: GuiHarnessId;
  readonly account: CloneTargetAccount;
  readonly viewer: ModelCatalogViewer;
}): string | null {
  const { queryClient, targetHostId, harnessId, account, viewer } = input;
  const { profileId } = account;
  // Neither the ambient catalog nor the last run names the Terminal login.
  // A newer provider-list answer cannot tie either one to its current account.
  if (profileId === null && managedProviderForHarness(harnessId) !== null)
    return null;
  // A new chat uses the target's default OpenCode line and has no working
  // directory. Only this account's catalog can supply its default model.
  const cachedModels = readVerifiedModelCatalog({
    queryClient,
    hostId: targetHostId,
    client: input.targetClient,
    viewer,
    queryKey: hostQueryKeys.method<HostRpcRegistry, "agent.gui.listModels">(
      targetHostId,
      "agent.gui.listModels",
      {
        harnessId,
        workingDirectory: null,
        ...(profileId === null ? {} : { profileId }),
      },
    ),
  })?.models;
  if (cachedModels !== undefined) {
    const remembered = viewerOwnsClonePreferences(viewer)
      ? readHostOwnLastModel(targetHostId, harnessId)
      : null;
    return (
      cachedModels.find((model) => model.slug === remembered)?.slug ??
      pickDefaultModel(cachedModels)?.slug ??
      null
    );
  }
  return readQualifiedRememberedCloneModel(input);
}

function readQualifiedRememberedCloneModel(input: {
  readonly targetHostId: string;
  readonly harnessId: GuiHarnessId;
  readonly account: CloneTargetAccount;
  readonly viewer: ModelCatalogViewer;
}): string | null {
  const { targetHostId, harnessId, account, viewer } = input;
  const { profileId, profileBinding } = account;
  if (!viewerOwnsClonePreferences(viewer)) return null;
  const memory = useComposerRunSettingsStore.getState();
  if (!globalLastRunSettingsAreHostOwned(memory, targetHostId)) return null;
  const lastRun = selectGlobalLastRunSettings(memory, targetHostId);
  return lastRun?.harnessId === harnessId &&
    lastRun.profileId === profileId &&
    profileBindingsEqual(lastRun.profileBinding, profileBinding)
    ? lastRun.model || null
    : null;
}

/** The provider whose managed accounts the tuple's named account belongs to,
 *  or `null` for a Terminal selection or a harness without managed accounts. */
function managedProviderOf(settings: ChatRunSettings): ProviderId | null {
  if ([null, AMBIENT_PROFILE_ID_SENTINEL].includes(settings.profileId))
    return null;
  return managedProviderForHarness(settings.harnessId);
}

function managedProviderForHarness(harnessId: GuiHarnessId): ProviderId | null {
  const providerId = providerCliIdForHarness(harnessId);
  return providerId !== null && providerSupportsManagedProfiles(providerId)
    ? providerId
    : null;
}

/**
 * The source's account list, which identifies the account the tuple names:
 * through the source list's own pin rule, so a pin the source publishes only
 * as an alias of a moved account still names that account. Not asked when the
 * tuple carries its account's key, nor once the clone's source deadline has
 * ended or the clone was cancelled.
 */
function sourceProviderList(
  input: ResolveClonedChatSettingsInput,
  managedProvider: ProviderId | null,
): Promise<ProviderList | null> {
  const client = input.sourceClient;
  if (
    client === null ||
    managedProvider === null ||
    input.tuple.settings.profileBinding !== undefined ||
    input.sourceReadDeadline.signal.aborted ||
    input.cancel.aborted
  )
    return Promise.resolve(null);
  return input
    .readCloneHostSettings({
      client,
      hostId: input.sourceHostId,
      method: "providers.list",
      params: { native: null },
      deadline: input.sourceReadDeadline,
    })
    .then((response) =>
      response === null ? null : providerListOf(response, managedProvider),
    );
}

/** The retry's account on the target, by {@link accountOnTarget} once the
 *  target's account list has answered. */
function accountForRetry(input: {
  readonly settings: ChatRunSettings;
  readonly targetList: ProviderList | null;
  readonly sourceList: ProviderList | null;
  readonly remembered: RememberedProfile | null;
}): ResolvedClonedChatSettings {
  const { settings } = input;
  // A list that did not answer is no evidence the source's account is absent:
  // take the target's remembered choice as it stands, with no notice. A
  // remembered account the target has since removed is refused by the target
  // itself, and the clone ends there.
  if (input.targetList === null)
    return {
      status: "ready",
      settings: settingsForProfile(
        settings,
        input.remembered?.profileId ?? null,
        undefined,
      ),
      fallenBackToAmbient: false,
    };
  const sourceKey = sourceKeyOf(settings, input.sourceList);
  const account = accountOnTarget({
    targetList: input.targetList,
    sourceKey,
    remembered: input.remembered,
    requireSignedInTerminal: false,
  });
  return {
    status: "ready",
    settings: settingsForProfile(
      settings,
      account?.profileId ?? null,
      account?.profileBinding,
    ),
    fallenBackToAmbient: account?.fallenBackToAmbient ?? sourceKey !== null,
  };
}

/**
 * The permission mode the clone is created with, measured by what each
 * computer RUNS a mode as: a host that knows `auto` runs the retired
 * `supervised` and `auto_accept_edits` as `auto`, a host from before `auto`
 * runs them as themselves. The level the source ran its mode at is the
 * ceiling; the clone is never created above it, and a target that runs
 * nothing at or below it is a refusal, not a promotion.
 *
 * - A **live** tuple keeps its mode when the target runs it at that level,
 *   else takes the nearest mode below it that the target runs.
 * - A **stale** tuple's mode may be one the person has since narrowed, so it
 *   does not carry: the clone takes the least permissive mode the target runs
 *   for that harness, and the person can raise it in the clone.
 *
 * Without the target's catalog - a read that failed or ran out of budget -
 * nothing is known about what it runs, so every mode is taken as runnable and
 * the same walk still never goes above the ceiling. (A catalog that answered
 * without the harness never reaches here: the clone is created on the
 * target's defaults instead.)
 */
function permissionModeForTarget(input: {
  readonly tuple: CloneRetryTuple;
  readonly sourceHostId: string;
  readonly targetHostId: string;
  readonly targetRow: {
    readonly supportedPermissionModes: ReadonlyArray<PermissionMode>;
  } | null;
}): ChatRunSettings | ClonedChatPermissionModeUnsupported {
  const { settings, live } = input.tuple;
  // Through the same two-proof predicate every composer uses, with the chat
  // half explicitly `null`: a clone CREATES a chat on the target, so no
  // `chat.subscribe` line has been negotiated for it and the catalog line is
  // genuinely all this path can know. A source this window holds no manifest
  // for reads as one from before `auto`, so a retired mode counts as the
  // narrower mode it names - the side that can only refuse a clone, never
  // widen one.
  const targetKnowsAutoMode = knowsAutoModeOn(input.targetHostId);
  const targetRunsAs = (mode: PermissionMode): PermissionMode =>
    runsAs(mode, targetKnowsAutoMode);
  const runnable = (mode: PermissionMode): boolean =>
    input.targetRow === null ||
    composerOffersPermissionMode(
      input.targetRow.supportedPermissionModes,
      mode,
      targetKnowsAutoMode,
    );
  const sourceRanAs = runsAs(
    settings.permissionMode,
    knowsAutoModeOn(input.sourceHostId),
  );
  const ceiling = ALL_PERMISSION_MODES.indexOf(sourceRanAs);
  const withMode = (candidate: PermissionMode): ChatRunSettings =>
    candidate === targetRunsAs(settings.permissionMode)
      ? settings
      : { ...settings, permissionMode: candidate };
  // The modes at or below the ceiling, deduplicated by what the target runs
  // each as, keeping the first spelling: the ones a person could tell apart
  // there, and the ones a refusal names.
  const attemptedModes: PermissionMode[] = [];
  const atOrBelow: PermissionMode[] = [];
  for (const mode of modesAtOrBelow(sourceRanAs)) {
    const candidate = targetRunsAs(mode);
    if (atOrBelow.includes(candidate)) continue;
    atOrBelow.push(candidate);
    attemptedModes.push(mode);
  }
  const refusal: ClonedChatPermissionModeUnsupported = {
    status: "permission-mode-unsupported",
    harnessId: settings.harnessId,
    attemptedModes,
  };
  if (live) {
    const nearest = atOrBelow.find(
      (candidate) =>
        ALL_PERMISSION_MODES.indexOf(candidate) <= ceiling &&
        runnable(candidate),
    );
    return nearest === undefined ? refusal : withMode(nearest);
  }
  const leastPermissive = ALL_PERMISSION_MODES.map(targetRunsAs).find(runnable);
  return leastPermissive === undefined ||
    ALL_PERMISSION_MODES.indexOf(leastPermissive) > ceiling
    ? refusal
    : withMode(leastPermissive);
}

/** Whether `hostId`'s negotiated harness-catalog line knows `auto`; `false`
 *  for a host this window holds no manifest for. */
function knowsAutoModeOn(hostId: string): boolean {
  return autoModeOfferableHere(
    getNegotiatedHostMethodVersion(hostId, "agent.gui.listHarnesses"),
    null,
  );
}

/** What a computer runs a stored mode as: a line that knows `auto` runs the
 *  retired modes as `auto`, any other line as themselves. */
function runsAs(mode: PermissionMode, knowsAutoMode: boolean): PermissionMode {
  return knowsAutoMode ? toSelectablePermissionMode(mode) : mode;
}

/** `mode`, then every mode with less permission than it, nearest first. */
function modesAtOrBelow(mode: PermissionMode): ReadonlyArray<PermissionMode> {
  return ALL_PERMISSION_MODES.slice(
    0,
    ALL_PERMISSION_MODES.indexOf(mode) + 1,
  ).toReversed();
}

interface ProviderList {
  readonly profiles: ReadonlyArray<ProviderProfile>;
  readonly removedProfiles: readonly RemovedProviderProfile[];
  /** The computer's Terminal login, on a line that reports it apart from the
   *  rows; `undefined` on an older line. */
  readonly localSignIn: ProviderLocalSignIn | undefined;
}

/** One provider's accounts out of a `providers.list` answer; an older computer
 *  sends no removed profiles. */
function providerListOf(
  response: ProvidersListAnswer,
  providerId: ProviderId,
): ProviderList {
  const provider = response.providers.find(
    (entry) => entry.providerId === providerId,
  );
  return {
    profiles: provider?.profiles ?? [],
    removedProfiles: removedProfilesForProvider(response, providerId),
    localSignIn: provider?.localSignIn,
  };
}

/**
 * Whether the target's Terminal sign-in can run the clone. A current list
 * may carry no Terminal row at all: the login is either reported beside the
 * rows (`localSignIn`) or folded into the managed row that is the same account
 * (`terminalOnThisComputer`).
 */
function terminalSignInEnabled(list: ProviderList): boolean {
  const terminalRow = list.profiles.find(
    (profile) => profile.kind === "ambient",
  );
  if (terminalRow !== undefined) return terminalRow.enabled;
  if (list.localSignIn !== undefined)
    return list.localSignIn.status !== "disabled";
  return list.profiles.some(
    (profile) => profile.terminalOnThisComputer === true && profile.enabled,
  );
}

interface CloneTargetAccount {
  readonly profileId: string | null;
  readonly profileBinding: ProfileBinding | undefined;
  readonly fallenBackToAmbient: boolean;
}

/**
 * A managed account on the target, in the order the target itself applies to
 * a clone it copies settings for: the source's own account when an enabled
 * row of the target holds the same one (same spend-scope key); else the account the
 * target last ran this harness on, while it can still run it; else its
 * Terminal sign-in when usable; else its first enabled managed account.
 *
 * A landing on the Terminal sign-in is reported only when the source's
 * account is known by its key and the target's list does not run it: that is
 * the one fact the notice states.
 */
function accountOnTarget(input: {
  readonly targetList: ProviderList;
  readonly sourceKey: SpendScopeKey | null;
  readonly remembered: RememberedProfile | null;
  readonly requireSignedInTerminal: boolean;
}): CloneTargetAccount | null {
  const { sourceKey, targetList } = input;
  const profiles = input.requireSignedInTerminal
    ? targetList.profiles.map((profile) =>
        profile.auth.status === "authenticated" ||
        profile.auth.status === "configured"
          ? profile
          : { ...profile, enabled: false },
      )
    : targetList.profiles;
  // Among the rows that can run it: a list can hold several homes for one
  // account, and a disabled one listed first must not hide an enabled copy.
  const resolution = resolveInheritedProfile(
    sourceKey,
    profiles
      .filter((profile) => profile.enabled)
      .map((profile) => ({
        profileId: normalizedProfileId(profile),
        spendScopeKey: spendScopeKeyOf(profile),
      })),
  );
  if (resolution.kind === "match" && sourceKey !== null)
    return {
      profileId: resolution.profileId,
      profileBinding:
        resolution.profileId === null
          ? undefined
          : { kind: "key", key: sourceKey },
      fallenBackToAmbient: false,
    };
  const terminal = {
    profileId: null,
    profileBinding: undefined,
    fallenBackToAmbient: sourceKey !== null,
  };
  const terminalEnabled =
    terminalSignInEnabled({ ...targetList, profiles }) &&
    (!input.requireSignedInTerminal ||
      targetList.localSignIn === undefined ||
      targetList.localSignIn.status === "signed-in");
  const remembered = input.remembered;
  if (remembered !== null) {
    if (remembered.profileId === null) {
      if (terminalEnabled) return terminal;
    } else {
      // Through the target list's own pin rule, as the source's pin is read:
      // a remembered id the list now carries only as an alias of a moved
      // account still names that account, under its current id.
      const row = resolvedProfileRow(
        profiles,
        targetList.removedProfiles,
        remembered.profileId,
      );
      if (row !== null && row.enabled) return onAccount(row);
    }
  }
  if (terminalEnabled) return terminal;
  const firstManaged = profiles.find(
    (profile) => profile.kind !== "ambient" && profile.enabled,
  );
  return firstManaged === undefined ? null : onAccount(firstManaged);
}

/** The source account's key: the one the tuple carries, else the one the
 *  source's own list states for the account it names. */
function sourceKeyOf(
  settings: ChatRunSettings,
  sourceList: ProviderList | null,
): SpendScopeKey | null {
  if (settings.profileBinding?.kind === "key")
    return settings.profileBinding.key;
  const identity =
    sourceList === null
      ? undefined
      : resolvedProfileRow(
          sourceList.profiles,
          sourceList.removedProfiles,
          settings.profileId,
        )?.credentialIdentity;
  return identity?.kind === "spend-scoped" ? identity.spendScopeKey : null;
}

function spendScopeKeyOf(profile: ProviderProfile): SpendScopeKey | null {
  return profile.credentialIdentity?.kind === "spend-scoped"
    ? profile.credentialIdentity.spendScopeKey
    : null;
}

/** The tuple on one of the target's rows, silently: the person's own account
 *  there, or a Terminal row. */
function onAccount(profile: ProviderProfile): CloneTargetAccount {
  const profileId = normalizedProfileId(profile);
  const key = spendScopeKeyOf(profile);
  return {
    profileId,
    profileBinding:
      profileId === null || key === null ? undefined : { kind: "key", key },
    fallenBackToAmbient: false,
  };
}

/** Preserve the tuple's identity when a selection changes none of its fields. */
function settingsForProfile(
  settings: ChatRunSettings,
  profileId: string | null,
  profileBinding: ProfileBinding | undefined,
): ChatRunSettings {
  const binding = profileId === null ? undefined : profileBinding;
  return settings.profileId === profileId &&
    profileBindingsEqual(settings.profileBinding, binding)
    ? settings
    : { ...settings, profileId, profileBinding: binding };
}
