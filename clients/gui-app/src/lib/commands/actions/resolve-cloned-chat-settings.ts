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
  type PermissionMode,
} from "@/components/home/data/landing-options";
import {
  ALL_PERMISSION_MODES,
  toSelectablePermissionMode,
} from "@traycer/protocol/persistence/epic/foundation";
import { readWithinCloneSourceBudget } from "@/lib/commands/actions/clone-source-read";

export interface ResolvedClonedChatSettings {
  readonly status: "ready";
  readonly settings: ChatRunSettings;
  /** The source named an account and the clone runs on the target's
   *  Terminal sign-in instead. */
  readonly fallenBackToAmbient: boolean;
}

/**
 * The target's matching harness runs neither the source's mode nor any mode
 * below it, so there is no tuple to create with.
 *
 * A REFUSAL rather than a further clamp, and the reason is the one-way rule: a
 * clone may run on a mode less permissive than its source's, never on one
 * more permissive. When nothing at or below the source's mode is left, the
 * only remaining tuples would grant the clone more than the person granted the
 * chat they are cloning, so the clone stops and says so.
 */
export interface ClonedChatPermissionModeUnsupported {
  readonly status: "permission-mode-unsupported";
  readonly harnessId: string;
  /** The modes tried against the target, the source's first - what the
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

/**
 * The source chat's tuple as the TARGET can run it. Never stops for the
 * account: the clone lands on the source's account when the target proves it
 * holds the same one, else on the account the person last used there, else on
 * the target's Terminal sign-in - the rule the target itself applies to the
 * settings it copies onto a clone. Only the permission mode can refuse (see
 * {@link ClonedChatPermissionModeUnsupported}).
 */
export async function resolveClonedChatSettings(input: {
  readonly sourceSettings: ChatRunSettings;
  /** The source chat's computer, asked within the clone's source budget to
   *  identify its account; `null` when it is not in the directory. */
  readonly sourceClient: HostClient<HostRpcRegistry> | null;
  /** `null` when this window cannot address the target: nothing can be
   *  checked against it, so the mode stands and the account is its Terminal
   *  sign-in. */
  readonly targetClient: HostClient<HostRpcRegistry> | null;
  /** The account last used for this harness on the target, `null` for its
   *  Terminal sign-in. */
  readonly targetLastUsedProfileId: string | null;
  readonly abort: AbortSignal;
}): Promise<ClonedChatSettingsResolution> {
  const targetClient = input.targetClient;
  // Clamp the MODE against the target's catalog before anything else, so every
  // return below carries a tuple that host can actually accept.
  const clamped =
    targetClient === null
      ? input.sourceSettings
      : await permissionModeForTarget(input.sourceSettings, targetClient);
  // The refusal short-circuits everything below: there is no tuple to resolve a
  // profile for, and continuing would put an unsupported mode into the create.
  if ("status" in clamped) return clamped;
  const sourceSettings = clamped;
  if ([null, AMBIENT_PROFILE_ID_SENTINEL].includes(sourceSettings.profileId))
    return {
      status: "ready",
      settings: settingsForProfile(sourceSettings, null, undefined),
      fallenBackToAmbient: false,
    };
  const providerId = providerCliIdForHarness(sourceSettings.harnessId);
  if (providerId === null || targetClient === null)
    return onTerminalSignIn(sourceSettings);
  // A target that cannot list its accounts proves none of them, and nothing is
  // left to choose between: the Terminal sign-in is the one account a create
  // can name without the list.
  const targetList = await readProviderList(targetClient, providerId);
  if (targetList === null || !providerSupportsManagedProfiles(providerId))
    return onTerminalSignIn(sourceSettings);
  let sourceKey =
    sourceSettings.profileBinding?.kind === "key"
      ? sourceSettings.profileBinding.key
      : null;
  if (
    sourceSettings.profileBinding === undefined &&
    input.sourceClient !== null
  ) {
    // Through the source list's own pin rule, so a pin the source publishes
    // only as an alias of a moved account still names that account. A
    // removed id, or one more than one row lists, stays unidentified.
    const sourceList = await readWithinCloneSourceBudget(
      readProviderList(input.sourceClient, providerId),
      input.abort,
    );
    const identity =
      sourceList === null
        ? undefined
        : resolvedProfileRow(
            sourceList.profiles,
            sourceList.removedProfiles,
            sourceSettings.profileId,
          )?.credentialIdentity;
    if (identity?.kind === "spend-scoped") sourceKey = identity.spendScopeKey;
  }

  return resolveTargetProfile({
    sourceSettings,
    targetProfiles: targetList.profiles,
    sourceKey,
    targetLastUsedProfileId: input.targetLastUsedProfileId,
  });
}

/**
 * The source chat's settings with `permissionMode` resolved against the TARGET
 * host's catalog.
 *
 * The clone hands its tuple straight to the target's `epic.createChat`, and the
 * target refuses a turn on a mode its harness does not run - `auto` on any host
 * below the line that introduced it, `full_access` on a harness that only runs
 * `auto`.
 *
 * **Demotes only on POSITIVE evidence**, and that asymmetry is deliberate.
 * Proof is one row answering: the TARGET row named by `settings.harnessId`,
 * present in the catalog and not running the mode. Two other shapes are not
 * proof and leave the mode alone - a catalog read that FAILS (guessing from a
 * transient blip would silently change a durable setting), and a catalog with
 * no row for that harness at all (which says the target lacks the harness, a
 * different and honest failure the create will surface itself).
 *
 * **Only ever DOWN.** The source's mode first, then each mode below it in the
 * wire order (`supervised` < `auto_accept_edits` < `auto` < `full_access`),
 * nearest first. A clone may run with less permission than the chat it copies;
 * never with more, so a target that runs nothing at or below the source's mode
 * is a refusal, not a promotion.
 */
async function permissionModeForTarget(
  settings: ChatRunSettings,
  targetClient: HostClient<HostRpcRegistry>,
): Promise<ChatRunSettings | ClonedChatPermissionModeUnsupported> {
  const harnesses = await targetClient
    .request("agent.gui.listHarnesses", {})
    .then(
      (response) => response.harnesses,
      () => null,
    );
  if (harnesses === null) return settings;
  // The row this chat will actually RUN on, not the catalog as a whole. A
  // catalog-wide `some()` preserves a mode whenever ANY target harness offers
  // it, which is the wrong question on a mixed target: the create carries one
  // `harnessId`, and `assertPermissionModeSupported` on the host judges the
  // tuple against that harness alone.
  const targetRow = harnesses.find(
    (harness) => harness.id === settings.harnessId,
  );
  // No row is not positive evidence about the MODE - it says the target has no
  // such harness at all, which fails the create for a different and honest
  // reason. Clamping here would quietly rewrite the mode on the way to an
  // error about something else.
  if (targetRow === undefined) return settings;
  // An unconstrained row on a PRE-`auto` target says nothing about the wire:
  // that host serves unconstrained rows like any other and still cannot carry
  // the enum. The catalog request above has already completed on this client,
  // so the target's negotiated manifest is recorded by the time we get here - a
  // `null` reads as "cannot spell it", the safe direction.
  //
  // Through the same two-proof predicate every composer uses, with the chat
  // half explicitly `null`: a clone CREATES a chat on the target, so no
  // `chat.subscribe` line has been negotiated for it and the catalog line is
  // genuinely all this path can know.
  const targetHostId = targetClient.getActiveHostId() ?? null;
  const targetKnowsAutoMode = autoModeOfferableHere(
    targetHostId === null
      ? null
      : getNegotiatedHostMethodVersion(targetHostId, "agent.gui.listHarnesses"),
    null,
  );
  // What the target RUNS each candidate as, which is what its own check
  // judges: a host that knows `auto` runs the retired `supervised` and
  // `auto_accept_edits` as `auto`, so a chat stored on one of them is not
  // refused for it. A host from before `auto` still runs them as themselves.
  const runsAs = (mode: PermissionMode): PermissionMode =>
    targetKnowsAutoMode ? toSelectablePermissionMode(mode) : mode;
  const attemptedModes = [
    ...new Set(modesAtOrBelow(settings.permissionMode).map(runsAs)),
  ];
  for (const candidate of attemptedModes) {
    if (
      composerOffersPermissionMode(
        targetRow.supportedPermissionModes,
        candidate,
        targetKnowsAutoMode,
      )
    ) {
      return candidate === runsAs(settings.permissionMode)
        ? settings
        : { ...settings, permissionMode: candidate };
    }
  }
  return {
    status: "permission-mode-unsupported",
    harnessId: settings.harnessId,
    attemptedModes,
  };
}

/** `mode`, then every mode with less permission than it, nearest first. */
function modesAtOrBelow(mode: PermissionMode): ReadonlyArray<PermissionMode> {
  return ALL_PERMISSION_MODES.slice(
    0,
    ALL_PERMISSION_MODES.indexOf(mode) + 1,
  ).toReversed();
}

/** `null` when the read fails; an older computer sends no removed profiles. */
async function readProviderList(
  client: HostClient<HostRpcRegistry>,
  providerId: ProviderId,
): Promise<{
  readonly profiles: ReadonlyArray<ProviderProfile>;
  readonly removedProfiles: readonly RemovedProviderProfile[];
} | null> {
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
 * A managed account on the target: the source's own when the target holds the
 * same account (same spend-scope key) and it is enabled, else the account last
 * used for this harness there when the target still lists it enabled, else the
 * Terminal sign-in.
 */
function resolveTargetProfile(input: {
  readonly sourceSettings: ChatRunSettings;
  readonly targetProfiles: ReadonlyArray<ProviderProfile>;
  readonly sourceKey: SpendScopeKey | null;
  readonly targetLastUsedProfileId: string | null;
}): ResolvedClonedChatSettings {
  const { sourceSettings, targetProfiles, sourceKey } = input;
  const resolution = resolveInheritedProfile(
    sourceKey,
    targetProfiles.map((profile) => ({
      profileId: normalizedProfileId(profile),
      spendScopeKey: spendScopeKeyOf(profile),
    })),
  );
  if (resolution.kind === "match" && sourceKey !== null) {
    const matchingProfile = targetProfiles.find(
      (profile) => normalizedProfileId(profile) === resolution.profileId,
    );
    if (matchingProfile?.enabled === true)
      return {
        status: "ready",
        settings: settingsForProfile(sourceSettings, resolution.profileId, {
          kind: "key",
          key: sourceKey,
        }),
        fallenBackToAmbient: false,
      };
  }
  const lastUsedProfileId = input.targetLastUsedProfileId;
  const lastUsed =
    lastUsedProfileId === null
      ? undefined
      : targetProfiles.find(
          (profile) => normalizedProfileId(profile) === lastUsedProfileId,
        );
  if (lastUsed?.enabled === true) {
    const lastUsedKey = spendScopeKeyOf(lastUsed);
    return {
      status: "ready",
      settings: settingsForProfile(
        sourceSettings,
        lastUsedProfileId,
        lastUsedKey === null ? undefined : { kind: "key", key: lastUsedKey },
      ),
      fallenBackToAmbient: false,
    };
  }
  return onTerminalSignIn(sourceSettings);
}

function spendScopeKeyOf(profile: ProviderProfile): SpendScopeKey | null {
  return profile.credentialIdentity?.kind === "spend-scoped"
    ? profile.credentialIdentity.spendScopeKey
    : null;
}

/** The source's tuple on the target's Terminal sign-in. Only called for a
 *  source that named an account, which is what the fallback reports. */
function onTerminalSignIn(
  sourceSettings: ChatRunSettings,
): ResolvedClonedChatSettings {
  return {
    status: "ready",
    settings: settingsForProfile(sourceSettings, null, undefined),
    fallenBackToAmbient: true,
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
