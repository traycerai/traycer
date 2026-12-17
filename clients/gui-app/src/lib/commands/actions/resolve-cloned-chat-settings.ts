import {
  providerSupportsManagedProfiles,
  profileBindingsEqual,
  type ProfileBinding,
  resolveInheritedProfile,
} from "@traycer/protocol/host/provider-profile-inheritance";
import type { SpendScopeKey } from "@traycer/protocol/host/provider-credential-home-schemas";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { ChatRunSettings } from "@traycer/protocol/host/agent/gui/subscribe";
import { AMBIENT_PROFILE_ID_SENTINEL } from "@traycer/protocol/host/agent/shared";
import type { HostRpcRegistry } from "@traycer/protocol/host/index";
import type {
  ProviderId,
  ProviderProfile,
} from "@traycer/protocol/host/provider-schemas";
import { getNegotiatedHostMethodVersion } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { providerCliIdForHarness } from "@/lib/provider-ordering";
import {
  removedProfilesForProvider,
  resolvedProfileRow,
  type RemovedProviderProfile,
} from "@/components/providers/provider-profile-model";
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
  readBeforeDeadline,
} from "@/lib/commands/actions/clone-settings-read";

/**
 * The source chat's run settings as a clone's settings-only retry found them.
 *
 * `live` when the source computer answered during this clone, or an open
 * session holds them while its stream to that computer is connected. Anything
 * else - a retained session snapshot, a cached answer of any age, a frozen
 * document tuple - may predate a change the person has made since.
 */
export interface CloneRetryTuple {
  readonly settings: ChatRunSettings;
  readonly live: boolean;
}

interface ResolvedClonedChatSettings {
  readonly status: "ready";
  readonly settings: ChatRunSettings;
  /** The source named an account and the clone runs on the target's
   *  Terminal sign-in instead, by the target's own answer. */
  readonly fallenBackToAmbient: boolean;
}

/**
 * The target's matching harness runs no mode at or below the level the source
 * ran its mode at, so there is no tuple to create with.
 *
 * A REFUSAL rather than a further clamp, and the reason is the one-way rule: a
 * clone may run with less permission than its source, never with more. When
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

export type ClonedChatSettingsResolution =
  | ResolvedClonedChatSettings
  | ClonedChatPermissionModeUnsupported;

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
   *  click. */
  readonly sourceReadDeadline: AbortSignal;
  readonly targetHostId: string;
  /** `null` when the directory cannot address the target. */
  readonly targetClient: HostClient<HostRpcRegistry> | null;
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
 * for the account; only the permission mode can refuse (see
 * {@link ClonedChatPermissionModeUnsupported}).
 *
 * Harness, model and reasoning effort carry as read. The account and the
 * permission mode are each resolved against the target, from what its reads
 * answer within the clone's budget, and a read that does not answer narrows
 * the result rather than dropping the tuple.
 */
export async function resolveClonedChatSettings(
  input: ResolveClonedChatSettingsInput,
): Promise<ClonedChatSettingsResolution> {
  const { settings } = input.tuple;
  const managedProvider = managedProviderOf(settings);
  const reads = await readsForRetry(input, managedProvider);
  const clamped = permissionModeForTarget({
    tuple: input.tuple,
    sourceHostId: input.sourceHostId,
    targetHostId: input.targetHostId,
    targetRow:
      reads.harnesses?.find((harness) => harness.id === settings.harnessId) ??
      null,
  });
  if ("status" in clamped) return clamped;
  return accountForRetry({
    settings: clamped,
    managedProvider,
    targetList: reads.targetList,
    sourceList: reads.sourceList,
    remembered: input.targetRememberedProfile,
  });
}

/** The provider whose managed accounts the tuple's named account belongs to,
 *  or `null` for a Terminal selection or a harness without managed accounts. */
function managedProviderOf(settings: ChatRunSettings): ProviderId | null {
  if ([null, AMBIENT_PROFILE_ID_SENTINEL].includes(settings.profileId))
    return null;
  const providerId = providerCliIdForHarness(settings.harnessId);
  return providerId !== null && providerSupportsManagedProfiles(providerId)
    ? providerId
    : null;
}

/**
 * The target's catalog and account list, asked together under one deadline,
 * and the source's account list under the clone's own: the retry waits on at
 * most one budget per computer. `null` for each read that was not asked or
 * did not answer.
 */
async function readsForRetry(
  input: ResolveClonedChatSettingsInput,
  managedProvider: ProviderId | null,
): Promise<{
  readonly harnesses: ReadonlyArray<HarnessOption> | null;
  readonly targetList: ProviderList | null;
  readonly sourceList: ProviderList | null;
}> {
  const targetDeadline = cloneReadDeadline(input.cancel);
  const targetClient = input.targetClient;
  const sourceClient = input.sourceClient;
  const [harnesses, targetList, sourceList] = await Promise.all([
    targetClient === null
      ? null
      : readBeforeDeadline(
          targetClient
            .request("agent.gui.listHarnesses", {})
            .then((response) => response.harnesses),
          targetDeadline,
        ),
    targetClient === null || managedProvider === null
      ? null
      : readBeforeDeadline(
          readProviderList(targetClient, managedProvider),
          targetDeadline,
        ),
    // Through the source list's own pin rule, so a pin the source publishes
    // only as an alias of a moved account still names that account. Not
    // started for a clone already cancelled.
    sourceClient === null ||
    managedProvider === null ||
    input.tuple.settings.profileBinding !== undefined ||
    input.cancel.aborted
      ? null
      : readBeforeDeadline(
          readProviderList(sourceClient, managedProvider),
          input.sourceReadDeadline,
        ),
  ]);
  return { harnesses, targetList, sourceList };
}

/** The retry's account on the target, by {@link accountOnTarget} once the
 *  target's account list has answered. */
function accountForRetry(input: {
  readonly settings: ChatRunSettings;
  readonly managedProvider: ProviderId | null;
  readonly targetList: ProviderList | null;
  readonly sourceList: ProviderList | null;
  readonly remembered: RememberedProfile | null;
}): ResolvedClonedChatSettings {
  const { settings } = input;
  if ([null, AMBIENT_PROFILE_ID_SENTINEL].includes(settings.profileId))
    return {
      status: "ready",
      settings: settingsForProfile(settings, null, undefined),
      fallenBackToAmbient: false,
    };
  // A harness whose accounts this window cannot model runs on the Terminal
  // sign-in, the one account a create can name without a list.
  if (input.managedProvider === null) return onTerminalSignIn(settings, true);
  // A list that did not answer is no evidence the source's account is absent:
  // take the target's remembered choice as it stands, with no notice.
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
  return accountOnTarget({
    settings,
    targetList: input.targetList,
    sourceKey: sourceKeyOf(settings, input.sourceList),
    remembered: input.remembered,
  });
}

/**
 * The tuple's permission mode as the TARGET will run it, measured by what
 * each computer RUNS a mode as: a host that knows `auto` runs the retired
 * `supervised` and `auto_accept_edits` as `auto`, a host from before `auto`
 * runs them as themselves. The level the source ran its mode at is the
 * ceiling; nothing above it is ever chosen, and a target that runs nothing at
 * or below it is a refusal, not a promotion.
 *
 * - A **live** tuple keeps its mode when the target runs it at that level,
 *   else takes the nearest mode below it that the target runs.
 * - A **stale** tuple's mode may be one the person has since narrowed, so it
 *   does not carry: the clone takes the least permissive mode the target runs
 *   for that harness, and the person can raise it in the clone.
 *
 * Without the target's row for the harness - a catalog read that failed or
 * ran out of budget, or a catalog that lists no such harness - nothing is
 * known about what it runs, so every mode is taken as runnable and the same
 * walk still never goes above the ceiling.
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
}

/** `null` when the read fails; an older computer sends no removed profiles. */
async function readProviderList(
  client: HostClient<HostRpcRegistry>,
  providerId: ProviderId,
): Promise<ProviderList | null> {
  return client.request("providers.list", { native: null }).then(
    (response) => ({
      profiles:
        response.providers.find(
          (provider) => provider.providerId === providerId,
        )?.profiles ?? [],
      removedProfiles: removedProfilesForProvider(response, providerId),
    }),
    () => null,
  );
}

/**
 * A managed account on the target, in the order the target itself applies to
 * a clone it copies settings for: the source's own account when the target
 * holds the same one (same spend-scope key) enabled; else the account the
 * target last ran this harness on, while it is still enabled; else its
 * Terminal sign-in when enabled; else its first enabled managed account; else
 * the Terminal sign-in, for the target to refuse.
 *
 * Only a landing on the Terminal sign-in is reported: the source's account is
 * provably not on the target then, and that is the one fact the notice says.
 */
function accountOnTarget(input: {
  readonly settings: ChatRunSettings;
  readonly targetList: ProviderList;
  readonly sourceKey: SpendScopeKey | null;
  readonly remembered: RememberedProfile | null;
}): ResolvedClonedChatSettings {
  const { settings, sourceKey } = input;
  const profiles = input.targetList.profiles;
  const resolution = resolveInheritedProfile(
    sourceKey,
    profiles.map((profile) => ({
      profileId: normalizedProfileId(profile),
      spendScopeKey: spendScopeKeyOf(profile),
    })),
  );
  if (resolution.kind === "match" && sourceKey !== null) {
    const matchingProfile = profiles.find(
      (profile) => normalizedProfileId(profile) === resolution.profileId,
    );
    if (matchingProfile?.enabled === true)
      return {
        status: "ready",
        settings: settingsForProfile(settings, resolution.profileId, {
          kind: "key",
          key: sourceKey,
        }),
        fallenBackToAmbient: false,
      };
  }
  // Through the target list's own pin rule, as the source's pin is read: a
  // remembered id the list now carries only as an alias of a moved account
  // still names that account, under its current id.
  const remembered =
    input.remembered === null
      ? null
      : resolvedProfileRow(
          profiles,
          input.targetList.removedProfiles,
          input.remembered.profileId,
        );
  const terminal = profiles.find((profile) => profile.kind === "ambient");
  const firstManaged = profiles.find(
    (profile) => profile.kind !== "ambient" && profile.enabled,
  );
  const landing = [remembered, terminal, firstManaged].find(
    (profile): profile is ProviderProfile =>
      profile !== null && profile !== undefined && profile.enabled,
  );
  if (landing === undefined) return onTerminalSignIn(settings, true);
  const landingId = normalizedProfileId(landing);
  if (landingId === null) return onTerminalSignIn(settings, true);
  const landingKey = spendScopeKeyOf(landing);
  return {
    status: "ready",
    settings: settingsForProfile(
      settings,
      landingId,
      landingKey === null ? undefined : { kind: "key", key: landingKey },
    ),
    fallenBackToAmbient: false,
  };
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

function onTerminalSignIn(
  settings: ChatRunSettings,
  reported: boolean,
): ResolvedClonedChatSettings {
  return {
    status: "ready",
    settings: settingsForProfile(settings, null, undefined),
    fallenBackToAmbient: reported,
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
