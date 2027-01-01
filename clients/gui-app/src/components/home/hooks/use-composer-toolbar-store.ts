import { useMovingHost } from "@/stores/settings/move-activity";
import type {
  ListGuiHarnessesResponse,
  GuiHarnessOption,
} from "@traycer/protocol/host/index";
import type { NewBotPack } from "@/components/providers/provider-pack-readiness";
import type { ListGuiAgentModelsResponse } from "@traycer/protocol/host/index";
import { useNewBotVerification } from "./use-new-bot-verification";
import { boundAccountPreferences } from "@/lib/persist/preference-storage";
import {
  use,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useState,
} from "react";
import { QueryClientContext } from "@tanstack/react-query";
import { useStore } from "zustand";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { ChatRunSettings } from "@traycer/protocol/host/agent/gui/subscribe";
import type { HostRpcRegistry } from "@/lib/host";

import {
  findSelectedModel,
  type PermissionMode,
  type HarnessModelSelection,
  type ModelOption,
  type ProviderId,
  type ReasoningLevel,
  type ServiceTier,
} from "@/components/home/data/landing-options";
import { PaneVisibilityContext } from "@/components/epic-tabs/pane-visibility-context";
import { useSurfacePresence } from "@/components/epic-tabs/surface-presence";
import {
  useListActivity,
  useSurfaceActivity,
} from "@/components/home/composer/surface-activity-hooks";
import { useSettingsStore } from "@/stores/settings/settings-store";
import {
  createComposerToolbarStore,
  ownTraycerProfileId,
  settingsFromDerived,
  pickMemoryHost,
  type ComposerToolbarStore,
  type ComposerToolbarStoreState,
  type ComposerToolbarValues,
  type SelectionOnList,
} from "@/stores/composer/composer-toolbar-store";
import {
  recordAccountLastPick,
  type RunPick,
} from "@/stores/composer/account-last-pick-store";
import { commitSelection } from "@/stores/composer/commit-selection";
import { useComposerHarnessMemoryStore } from "@/stores/composer/composer-harness-memory-store";
import {
  useGuiHarnessesQueryForClient,
  useGuiHarnessModelsQueryForClient,
} from "@/hooks/harnesses/use-gui-harness-catalog";
import { useRegisterFocusedComposerControls } from "@/hooks/command-palette/use-register-composer-controls";
import { useResolvedSeededProfileId } from "@/hooks/providers/use-resolved-seeded-profile-id";
import type { FocusedComposerKind } from "@/lib/commands/types";
import type { ComposerSeedSource } from "@/lib/composer/composer-seed-source";
import { accountOnList } from "@/lib/composer/resolve-seeded-profile-id";
import { jsonValuesEqual } from "@/lib/json-values-equal";
import { providerCliIdForHarness } from "@/lib/provider-ordering";
import { removedProfilesForProvider } from "@/components/providers/provider-profile-model";
import {
  discoveringPackLine,
  newBotPack,
  providerPackBlocksExecution,
  providerPackPreparingByHarnessId,
} from "@/components/providers/provider-pack-readiness";
import type { OpencodeLine } from "@traycer/protocol/common/opencode-line";
import { accountForTraycerProfileId } from "@traycer/protocol/host/traycer-account-profile";
import { useChatOpencodeLine } from "@/hooks/harnesses/chat-opencode-line-context";
import {
  toolbarSeedKey,
  permissionFromChatRunSettings,
  reasoningFromChatRunSettings,
  selectionFromChatRunSettings,
  serviceTierFromChatRunSettings,
} from "@/lib/composer/chat-run-settings";
import { returnedSandboxRestoredOn } from "@/lib/sandboxes/returned-sandbox";
import { useTraycerAccounts } from "@/hooks/traycer-accounts/use-traycer-accounts";
import { accountsOfSent } from "@/lib/traycer-accounts/traycer-accounts";
import { useSandboxTraycerModels } from "@/hooks/sandboxes/use-sandbox-traycer-models-query";
import type { StageConfiguration } from "@/lib/sandboxes/sandbox-stage-model";
import { useStagedSandboxStore } from "@/stores/composer/staged-sandbox-store";
import type { ProvidersListResponse } from "@traycer/protocol/host/provider-schemas";
import { useOtherComposerProfiles } from "@/hooks/providers/use-signed-out-terminal-default-account";
import { useProvidersListForClient } from "@/hooks/providers/use-providers-list-query";
import { useHostMethodSchemaVersion } from "@/hooks/host/use-host-supports-method";
import type { SingleHostQueryResult } from "@/hooks/host/use-host-query";
import { onReadAfterNow, readNow } from "@/lib/query/read-after-now";
import {
  hiddenModelProvidersForHarness,
  modelProviderGroupId,
  providersListReportsHiddenModelProviders,
  withoutHiddenModelProviders,
} from "@/lib/providers/provider-hidden-model-providers";

const EMPTY_MODELS: ReadonlyArray<ModelOption> = [];

/**
 * The catalog a composer's toolbar store resolves selections against: WHICH
 * host's harnesses/models.
 */
export interface ComposerToolbarCatalogScope {
  /** A first live snapshot must replace edits to a read-only preview,
   * even if it supplies exactly the same settings as that preview. */
  readonly previewSettings?: boolean;
  /** An open chat can keep sending through a background refresh. A fork
   * also retains its target host's normal catalog fallback outside installs. */
  readonly verifyOnPackChangeOnly?: true;
  /**
   * The host this composer runs turns on - a chat tab's bound host, a fork
   * dialog's fixed host, the new-conversation modal's pinned host, the
   * landing page's active host. The harness + model catalog is fetched
   * through this client, so the harnesses/models the store resolves and
   * validates a selection against are that host's, never the app-wide
   * default's while the composer is bound elsewhere. `null` while that host's
   * client is still resolving: the catalog stays empty rather than borrowing
   * another host's.
   */
  readonly hostClient: HostClient<HostRpcRegistry> | null;
  /**
   * The same target host as `hostClient`, as an id: it keys the per-host
   * harness-memory reads/writes (`commitSelection` + the recording
   * `onSettingsChange` wrapper), so a selection committed on one host never
   * seeds or overwrites another host's remembered state. `null` while the
   * target host is still resolving - memory writes are dropped, never
   * misattributed.
   */
  readonly hostId: string | null;
  /**
   * Whether the chat this composer sends on can carry `permissionMode:
   * "auto"` on its negotiated `chat.subscribe` line, or `null` with no chat
   * session in scope (the landing composer - the chat it creates negotiates
   * its own line later).
   *
   * Unlike every other field here it cannot be derived from `hostId`:
   * `chat.subscribe` is a stream method and the negotiated-manifest registry
   * holds only unary ones, so it has to be handed down from a live session.
   * It reaches the STICKY CLAMP through `setCatalog`, which is what decides
   * the mode this composer actually sends.
   */
  readonly chatLineCarriesAutoMode: boolean | null;
  readonly ultracodeCarried: boolean;
  /**
   * The pin key a sandbox may be staged under for this composer, or `null` on
   * a surface that stages none. While one is staged the send runs on that
   * sandbox, so the toolbar presents the staged agent even if this host
   * cannot run it.
   */
  readonly stagedSurfaceKey: string | null;
  /**
   * Whether this composer's send wakes the resting sandbox its chat is bound
   * to. The send runs there, not on `hostId`, so the toolbar keeps the chat's
   * own pick, as it does for a staged sandbox.
   */
  readonly sendsToRestingSandbox: boolean;
  /** The configuration that sandbox runs in, whose owner says who can pay. */
  readonly restingConfiguration?: StageConfiguration;
  /** A mounted landing toolbar must reseed when a different account takes it. */
  readonly seedAccountId?: string | null | undefined;
  /**
   * What this composer starts on while nobody has picked an agent
   * (`useSandboxDefaultAgent`): `null` for the default one, `undefined` while
   * it is being read, which keeps the agent shown. An empty model is the
   * agent's default.
   */
  readonly startPick?: RunPick | null | undefined;
  /** This composer lets an unchosen account follow the new-agent default. */
  readonly defaultsSignedOutAccount?: boolean;
  /** The Traycer account shown for a message that already went out on it. */
  readonly sentPayer?: string | null;
}

/**
 * Creates this composer's private toolbar store (see
 * `createComposerToolbarStore` for the state model) and keeps it synchronized
 * with its external inputs:
 *
 * - settings-store defaults / the seeded settings (re-seeds when the seed
 *   identity changes);
 * - the harness + model catalog queries, gated on the surrounding
 *   `SurfaceActivityContext` and issued against `catalog.hostClient` (see
 *   `ComposerToolbarCatalogScope`);
 * - the latest `onSettingsChange` callback.
 *
 * When `registerAs !== null` (and the surface is active), the store's setters
 * are registered with the focused-composer-controls registry so the command
 * palette's "Switch model" / "Switch provider" items dispatch against this
 * composer.
 *
 * `seedSource` decides both WHAT seeds the store
 * and WHETHER a dead `profileId` may be silently corrected to ambient - the
 * load-bearing distinction that keeps this validation from fighting the
 * reauth gate's OWN missing-profile feature:
 * - `none`: no seed - the store falls back to settings-store defaults.
 * - `fallback` (fork dialogs, the landing composer, the new-conversation
 *   modal, and a chat composer's fallback-seeded window before its own
 *   settings hydrate): the seed is a picker default, not a commitment anyone
 *   is relying on - its `profileId` is validated against `seedSource.client`
 *   (the SAME host this composer will actually run turns on) and corrected
 *   to ambient (`null`) if dead, so it can never reach a fork/new-chat
 *   submission or falsely accuse itself of being "missing" in
 *   `useProviderReauthGate`.
 * - `authoritative` (a chat composer once its OWN `chat.settings` seed the
 *   composer): the seed IS a real commitment - a dead `profileId` is passed
 *   through UNVALIDATED so `useProviderReauthGate` (fed the identical
 *   `seedSource.kind`) can detect and BLOCK it with a banner, never silently
 *   swap to ambient behind the user's back.
 *
 * Returns the store itself: toolbar leaves subscribe to slices, submit paths
 * read `store.getState()`.
 */
export function useComposerToolbarStore(
  registerAs: FocusedComposerKind | null,
  seedSource: ComposerSeedSource,
  /** History keeps the saved choice. A chat runs with the fallback account's own model options. */
  onSettingsChange:
    | ((
        settings: ChatRunSettings,
        accountChosen: boolean,
        fallbackSettings: ChatRunSettings | null,
      ) => void)
    | null,
  catalog: ComposerToolbarCatalogScope,
): ComposerToolbarStore {
  const {
    hostClient,
    hostId,
    chatLineCarriesAutoMode,
    ultracodeCarried,
    stagedSurfaceKey,
    sendsToRestingSandbox,
    seedAccountId,
    defaultsSignedOutAccount,
    sentPayer,
  } = catalog;
  const activityEnabled = useSurfaceActivity();
  const lists = useListActivity(activityEnabled);
  // Asked below for a staged pick alone, so any other composer is not drawn
  // for it.
  const paneVisible = stagedSurfaceKey !== null && use(PaneVisibilityContext);
  const defaultPermission = useSettingsStore((s) => s.defaultPermission);
  const defaultSelection = useSettingsStore((s) => s.defaultSelection);
  const defaultReasoning = useSettingsStore((s) => s.defaultReasoning);
  const defaultServiceTier = useSettingsStore((s) => s.defaultServiceTier);
  const settingsSeed = seedSource.kind === "none" ? null : seedSource.settings;
  const seedIsAuthoritative = seedSource.kind === "authoritative";
  const providers = useProvidersListForClient(hostClient, lists);
  const { data: list, dataUpdatedAt: providerUpdatedAt } = providers;
  const stagedConfiguration = useStagedSandboxStore((s) =>
    stagedSurfaceKey === null
      ? undefined
      : s.bySurface[stagedSurfaceKey]?.target.configuration,
  );
  const staged = stagedConfiguration !== undefined;
  const sandboxRunTarget = sandboxRunTargetOf(staged, sendsToRestingSandbox);
  const payingAccounts = useTraycerAccounts({
    hostId,
    list,
    staged: stagedConfiguration,
    resting: catalog.restingConfiguration,
  });
  const traycerAccounts = useMemo(
    () => accountsOfSent(payingAccounts, sentPayer ?? null),
    [payingAccounts, sentPayer],
  );
  // Every composer launches the saved choice. Only a staged or sleeping
  // sandbox has its own catalog, independent of this host's installation.
  const providerVersion = useHostMethodSchemaVersion(hostId, "providers.list");
  // A known pre-10.6 peer cannot supply managedLines. An unresolved
  // handshake may, so keep its raw choice from the first render.
  const usesHostPacks =
    sandboxRunTarget === null &&
    (providerVersion === null ||
      providerVersion.major > 10 ||
      (providerVersion.major === 10 && providerVersion.minor >= 6));
  const chatLine = useChatOpencodeLine();
  const resolvedSettingsSeed = useNewConversationSeed(
    seedSource,
    activityEnabled,
    { usesHostPacks, list, chatLine },
  );
  // The seed's identity is the seed as given. The list's correction of its
  // account is not a new seed: it reaches the store through
  // `followSeedProfile`, never by replacing what the person picked since.
  const previewSettings = catalog.previewSettings === true;
  const settingsKey = toolbarSeedKey(settingsSeed, previewSettings);
  const settingsSeedKey =
    seedAccountId === undefined
      ? settingsKey
      : JSON.stringify([seedAccountId, settingsKey]);
  // The pick a box starts on is part of the seed's identity: it can answer
  // after the store was created, and must still land.
  const [startPick, setStartPick] = useState<RunPick | null>(null);
  const seedKey = seedKeyWithPick(settingsSeedKey, startPick);
  const seededValues = useMemo(
    () =>
      valuesFromSettingsSeed(resolvedSettingsSeed, {
        permission: defaultPermission,
        selection:
          startPick === null
            ? defaultSelection
            : {
                harnessId: startPick.harnessId,
                modelSlug: startPick.model,
                profileId: null,
              },
        ...(startPick === null || startPick.model.length === 0
          ? { reasoning: defaultReasoning, serviceTier: defaultServiceTier }
          : {
              reasoning: startPick.reasoningEffort ?? "",
              serviceTier: startPick.serviceTier ?? "",
            }),
        ultracode: false,
      }),
    [
      defaultPermission,
      defaultReasoning,
      defaultServiceTier,
      defaultSelection,
      resolvedSettingsSeed,
      startPick,
    ],
  );
  const [store] = useState(() => {
    const created = createComposerToolbarStore({
      // Every surface this hook serves configures a turn about to launch, at
      // the model's own default effort when the sticky one does not apply.
      purpose: "run",
      reasoningFallback: "model-default",
      seedKey,
      values: seededValues,
      // The recording wrapper is installed via the effect below - never the raw
      // caller callback - so it is the single, always-present write site.
      onSettingsChange: null,
      hostId,
      chatLineCarriesAutoMode,
      ultracodeCarried,
      defaultsSignedOutAccount,
      traycerAccounts,
    });
    created.setState({ onModelPick: recordAccountLastPick });
    return created;
  });
  const noteEdited = useStartPickAnswer({
    store,
    settingsSeedKey,
    answer: catalog.startPick,
    startPick,
    setStartPick,
  });
  // The store's `onSettingsChange` is ALWAYS this recording wrapper, even when
  // the surface passes `onSettingsChange: null` (fork dialogs / add-node), so
  // their edits still populate memory. It records ONLY when the resolved slug is
  // catalog-confirmed (`selectionCatalogConfirmed`, exposed by the store) - the
  // catalog-confirmed write gate - so a seed, a surface reroute (the store
  // suppresses the emit), or an unvalidated/stale remembered slug is never
  // written. `record()` also self-guards an empty model.
  const recordingOnSettingsChange = useCallback(
    (settings: ChatRunSettings) => {
      noteEdited();
      if (
        seedAccountId !== undefined &&
        (boundAccountPreferences()?.accountId ?? null) !== seedAccountId
      )
        return;
      // Precondition: every store emit site `set()`s the derived state BEFORE
      // invoking `onSettingsChange`, so `getState().selectionCatalogConfirmed`
      // here reflects the very settings being emitted - the write gate does not
      // race the emit. The memory write is keyed by the store-carried target
      // host (`catalog.hostId`) - the same host the confirming catalog was
      // fetched from - so the record can never land in another host's bucket.
      const state = store.getState();
      const memoryHost = pickMemoryHost(state);
      if (memoryHost !== null && state.selectionCatalogConfirmed) {
        const memory = useComposerHarnessMemoryStore.getState();
        if (state.catalog.defaultsSignedOutAccount && !state.accountChosen) {
          memory.recordModelSelection(memoryHost, settings);
        } else {
          memory.record(memoryHost, settings);
        }
      }
      onSettingsChange?.(
        settings,
        state.accountChosen,
        settings.profileId === state.selection.profileId
          ? null
          : settingsFromDerived(state),
      );
    },
    [store, onSettingsChange, seedAccountId, noteEdited],
  );
  useEffect(() => {
    store.getState().setOnSettingsChange(recordingOnSettingsChange);
  }, [store, recordingOnSettingsChange]);
  // Re-seed when the seed identity changes (applySeed no-ops on a matching
  // key, so default-value churn never clobbers user edits). A LAYOUT effect,
  // not a passive one: the transition-window gap - a seed account the list
  // corrects (e.g. `resolveSeededProfileId` clearing a stale pin once
  // `providers.list` settles) must land in the store before the browser
  // paints, so a submit triggered by the very next user interaction can never
  // read a stale committed `selection` through a passive-effect scheduling
  // gap. `applySeed`'s no-op-on-matching-key guard and `followSeedProfile`'s
  // no-op on an unchanged account and host keep this synchronous timing
  // side-effect-free for every other render.
  const seeded = settingsSeed !== null;
  const selectionOnList = useSelectionOnList(store, list);
  useLayoutEffect(() => {
    const state = store.getState();
    state.applySeed(seedKey, seededValues);
    if ((state.previewSettings ?? false) !== previewSettings)
      store.setState({ previewSettings });
    if (seeded)
      state.followSeedProfile(
        seedKey,
        hostId,
        seededValues.selection.profileId,
        selectionOnList,
      );
  }, [
    store,
    seedKey,
    seededValues,
    seeded,
    hostId,
    selectionOnList,
    previewSettings,
  ]);

  // Feed the catalog. The models query follows the store's RESOLVED harness
  // (availability rerouting included); `modelsHarnessId` rides along so a
  // stale response can never resolve a slug for the wrong harness.
  const harnessId = useStore(store, (s) => s.selection.harnessId);
  const profileId = useStore(store, (s) => s.selection.profileId);
  const newBotRetry = useNewBotRetry(hostId, usesHostPacks);
  const { pick, pack } = useNewBotPick(store, usesHostPacks, list, chatLine);
  const harnessesQuery = useGuiHarnessesQueryForClient(hostClient, lists);
  const {
    models: modelsData,
    failed: modelsFailed,
    modelsQuery,
  } = useToolbarModelsData({
    hostClient,
    harnessId,
    profileId,
    activityEnabled,
    pack: catalog.verifyOnPackChangeOnly && !pack?.pack ? null : pack,
    cloudTraycer: sandboxRunTarget !== null && harnessId === "traycer",
  });
  // Read the cache regardless of `activityEnabled`. The gate above already does
  // the whole job it exists for - an inactive surface fetches nothing and holds
  // no observer - and `enabled:false` does not evict what is already cached.
  // Blanking the catalog on top of that is not a narrower subscription, it is
  // this composer throwing away its own resolved state: `selectedModel` goes
  // null, and with it the reasoning-effort and fast-mode chips (both derived
  // from the model's advertised options) plus `supportedPermissionModes`.
  // An unfocused split pane can still be visible.
  const harnesses = harnessesQuery.data?.harnesses;
  const { models, modelsLoaded } = useShownToolbarModels({
    store,
    hostClient,
    hostId,
    harnessId,
    modelsData,
    activityEnabled,
    seedIsAuthoritative,
  });
  const { currentPack, held, keep, pickDownloading, loaded, failed } =
    useInstallation({
      strict: !catalog.verifyOnPackChangeOnly,
      store,
      hostId,
      hostClient,
      activityEnabled,
      pick,
      pack,
      providers,
      harnessId,
      harnessesQuery,
      modelsQuery,
      models,
      modelsLoaded,
      modelsFailed,
    });
  const keepsUnavailablePick = sandboxRunTarget !== null || keep;
  // Before the catalog push below: a stage's push reads these to keep the pick
  // on screen. Read here, not in render: a restore marks its stage after
  // writing it, and the mark lives outside React. Only a composer on screen
  // has a shown pick: retained drafts share the window's surface, and one
  // showing nothing keeps its own. On screen, not focused: a split's other
  // side is unfocused and still showing.
  useEffect(() => {
    store.setState({
      sandboxRunTarget,
      pickDownloading,
      stageKeepsShownPick:
        paneVisible &&
        sandboxRunTarget === "staged" &&
        !returnedSandboxRestoredOn(stagedSurfaceKey),
    });
  }, [paneVisible, pickDownloading, store, sandboxRunTarget, stagedSurfaceKey]);
  // A sandbox started from here is paid by the chat's account. Only the
  // composer on screen says which: retained drafts share the window's surface.
  const ownTraycerAccount = useStore(store, ownTraycerProfileId);
  useLayoutEffect(() => {
    if (stagedSurfaceKey === null || !paneVisible) return;
    useStagedSandboxStore
      .getState()
      .setChatAccount(
        stagedSurfaceKey,
        ownTraycerAccount === null
          ? null
          : accountForTraycerProfileId(ownTraycerAccount),
      );
  }, [ownTraycerAccount, paneVisible, stagedSurfaceKey]);
  const moving = useMovingHost(hostId);
  useEffect(() => {
    // A restart can empty both catalogs. Keep the same computer's shown
    // model until its live catalog can take over again.
    if (
      registerAs === "landing" &&
      moving &&
      store.getState().catalog.hostId === hostId
    )
      return;
    store.getState().setCatalog({
      hostId,
      harnesses,
      modelsHarnessId: harnessId,
      modelsProfileId: profileId,
      newBotPack: currentPack,
      newBotRetry,
      waitingForPack: held,
      models,
      modelsLoaded: loaded,
      modelsFailed: failed,
      // The cloud list and the installation gate say nothing about the guest's answer.
      guestModelsAnswered:
        registerAs === "landing" &&
        sandboxRunTarget === null &&
        !modelsQuery.isPlaceholderData &&
        (modelsQuery.data !== undefined || modelsQuery.isError),
      chatLineCarriesAutoMode,
      ultracodeCarried,
      keepsUnavailablePick,
      defaultsSignedOutAccount,
      traycerAccounts,
    });
  }, [
    store,
    moving,
    hostId,
    harnesses,
    models,
    loaded,
    failed,
    registerAs,
    modelsQuery.isPlaceholderData,
    modelsQuery.data,
    modelsQuery.isError,
    currentPack,
    newBotRetry,
    held,
    harnessId,
    profileId,
    chatLineCarriesAutoMode,
    ultracodeCarried,
    keepsUnavailablePick,
    defaultsSignedOutAccount,
    traycerAccounts,
    // The push re-derives a stage's model hold on its own when only this moved.
    sandboxRunTarget,
  ]);

  const registeredControls = useMemo(() => {
    const actions = store.getState();
    const commitModel = (harnessId: ProviderId, modelSlug: string | null) => {
      const current = store.getState().selection;
      const otherProfileId = defaultsSignedOutAccount ? undefined : null;
      const profileId =
        current.harnessId === harnessId ? current.profileId : otherProfileId;
      commitSelection(store, harnessId, modelSlug, profileId);
    };
    return {
      setReasoning: actions.setReasoning,
      setServiceTier: actions.setServiceTier,
      setPermission: actions.setPermission,
      switchHarness: (harnessId: ProviderId) => commitModel(harnessId, null),
      selectModel: commitModel,
    };
  }, [defaultsSignedOutAccount, store]);
  // The palette's composer subpages list the catalog of the SAME host this
  // store reads it through, so what they offer is what `switchHarness` /
  // `selectModel` can commit against.
  const focusedKind = activityEnabled ? registerAs : null;
  const otherProfileIds = useOtherComposerProfiles(
    hostId,
    harnessId,
    {
      list,
      evidence: {
        harnesses,
        catalogUpdatedAt: harnessesQuery.dataUpdatedAt,
        providerUpdatedAt,
      },
    },
    defaultsSignedOutAccount === true && focusedKind !== null,
  );
  const catalogSelection = useMemo(
    () => ({
      harnessId,
      profileId,
      ...((otherProfileIds === null ||
        Object.keys(otherProfileIds).length > 0) && { otherProfileIds }),
    }),
    [harnessId, profileId, otherProfileIds],
  );
  useRegisterFocusedComposerControls(
    focusedKind,
    registeredControls,
    hostClient,
    catalogSelection,
  );

  return store;
}

function seedKeyWithPick(
  settingsSeedKey: string,
  startPick: RunPick | null,
): string {
  return startPick === null
    ? settingsSeedKey
    : JSON.stringify([settingsSeedKey, startPick]);
}

/**
 * Keeps `startPick`, the pick in this box's seed, on the answer its surface
 * read. A new seed key replaces the whole choice, so once the person has edited
 * over this seed the pick no longer moves. Returns what notes that edit.
 */
function useStartPickAnswer(input: {
  readonly store: ComposerToolbarStore;
  readonly settingsSeedKey: string;
  readonly answer: RunPick | null | undefined;
  readonly startPick: RunPick | null;
  readonly setStartPick: (pick: RunPick | null) => void;
}): () => void {
  const { store, settingsSeedKey, answer, startPick } = input;
  const [editedSeedKey, setEditedSeedKey] = useState<string | null>(null);
  const editPending = useStore(store, (s) => s.pendingSettingsEmit);
  const edited = editPending || editedSeedKey === settingsSeedKey;
  if (answer !== undefined && !edited && !jsonValuesEqual(answer, startPick))
    input.setStartPick(answer);
  return useCallback(
    () => setEditedSeedKey(settingsSeedKey),
    [settingsSeedKey],
  );
}

function useNewConversationSeed(
  seedSource: ComposerSeedSource,
  activityEnabled: boolean,
  scope: {
    readonly usesHostPacks: boolean;
    readonly list: ProvidersListResponse | undefined;
    readonly chatLine: OpencodeLine | null;
  },
) {
  const { usesHostPacks, list, chatLine } = scope;
  const seedClient = seedSource.kind === "fallback" ? seedSource.client : null;
  const settingsSeed = seedSource.kind === "none" ? null : seedSource.settings;
  const seedIsAuthoritative = seedSource.kind === "authoritative";
  const rawSeedProfileId = settingsSeed?.profileId ?? null;
  const resolvedSeedProfileId = useResolvedSeededProfileId(
    settingsSeed?.harnessId ?? "traycer",
    rawSeedProfileId,
    activityEnabled && !seedIsAuthoritative,
    seedClient,
  );
  const effectiveSeedProfileId =
    seedIsAuthoritative ||
    (usesHostPacks &&
      settingsSeed !== null &&
      newBotPack(settingsSeed.harnessId, list?.providers, chatLine)?.pending ===
        true)
      ? rawSeedProfileId
      : resolvedSeedProfileId;
  return useMemo(() => {
    if (settingsSeed === null) return null;
    return effectiveSeedProfileId === settingsSeed.profileId
      ? settingsSeed
      : { ...settingsSeed, profileId: effectiveSeedProfileId };
  }, [settingsSeed, effectiveSeedProfileId]);
}
function useNewBotPick(
  store: ComposerToolbarStore,
  usesHostPacks: boolean,
  list: ProvidersListResponse | undefined,
  chatLine: OpencodeLine | null,
) {
  const pick = useStore(store, (state) =>
    usesHostPacks ? state.values.selection : null,
  );
  const pack = useMemo(
    () =>
      pick === null
        ? null
        : newBotPack(pick.harnessId, list?.providers, chatLine),
    [pick, list, chatLine],
  );

  return { pick, pack };
}
interface Installation {
  strict: boolean;
  hostClient: HostClient<HostRpcRegistry> | null;
  hostId: string | null;
  activityEnabled: boolean;
  store: ComposerToolbarStore;
  harnessId: ProviderId;
  pick: HarnessModelSelection | null;
  pack: NewBotPack | null;
  providers: SingleHostQueryResult<ProvidersListResponse>;
  harnessesQuery: SingleHostQueryResult<ListGuiHarnessesResponse>;
  modelsQuery: SingleHostQueryResult<ListGuiAgentModelsResponse>;
  models: ReadonlyArray<ModelOption>;
  modelsLoaded: boolean;
  modelsFailed: boolean;
}
function confirmed(
  input: Installation,
  harness: GuiHarnessOption | null | undefined,
) {
  const {
    pick,
    providers,
    harnessesQuery,
    modelsQuery,
    modelsLoaded,
    models,
    harnessId,
  } = input;
  return !(
    providers.isError ||
    harnessesQuery.isError ||
    !harness?.available ||
    harness.availabilityPending ||
    harness.error !== null ||
    modelsQuery.isError ||
    !modelsLoaded ||
    models.length === 0 ||
    harnessId !== pick?.harnessId ||
    (pick.modelSlug.length > 0 && findSelectedModel(models, pick) === null)
  );
}
function useNewBotRetry(hostId: string | null, newBot: boolean) {
  const version = useHostMethodSchemaVersion(hostId, "providers.ensurePack");
  if (!newBot) return undefined;
  return (
    version !== null &&
    (version.major > 1 || (version.major === 1 && version.minor >= 1))
  );
}
function needsFreshCatalog({ providers, modelsQuery }: Installation) {
  return (
    !providers.isFetchedAfterMount ||
    (modelsQuery.data !== undefined && !modelsQuery.isFetchedAfterMount)
  );
}

function selectedHarness({ pick, harnessesQuery }: Installation) {
  const harnesses = harnessesQuery.data?.harnesses;
  return pick && harnesses?.find((row) => row.id === pick.harnessId);
}

function useInstallCheck(
  input: Installation,
  managed: boolean,
  harness: GuiHarnessOption | null | undefined,
) {
  const {
    pack,
    hostClient,
    hostId,
    activityEnabled,
    store,
    providers,
    harnessesQuery,
    modelsQuery,
  } = input;
  const installing =
    managed &&
    pack !== null &&
    pack.pending &&
    (input.strict || pack.preparing !== null);
  const matches = managed && confirmed(input, harness);
  const verifying = useNewBotVerification({
    strict: input.strict,
    matches,
    version: pack?.installedVersion,
    store,
    client: hostClient,
    hostId,
    active: activityEnabled,
    managed,
    installing,
    cached: managed && needsFreshCatalog(input),
    providers,
    harnesses: harnessesQuery,
    models: modelsQuery,
  });
  return managed && (installing || verifying || (input.strict && !matches));
}
function useInstallation(input: Installation) {
  const {
    hostId,
    activityEnabled,
    store,
    pack,
    providers,
    harnessesQuery,
    modelsLoaded,
  } = input;
  const list = providers.data;
  const harness = selectedHarness(input);
  const managed = pack !== null && harness?.enabled !== false;
  const held = useInstallCheck(input, managed, harness);
  const legacy = usePickedAgentInstall({
    store,
    hostId,
    list: managed ? undefined : list,
    harnessesQuery,
    active: activityEnabled,
  });
  return {
    currentPack: managed ? pack : null,
    held,
    pickDownloading: !managed && legacy.downloading,
    keep: managed ? held || pack.pending : legacy.held,
    loaded: !held && modelsLoaded,
    failed: !held && input.modelsFailed,
  };
}

/** What a composer has seen of the installs on one host. */
interface InstallsSeen {
  /** The agents that cannot run there until their install ends. */
  readonly blocked: ReadonlySet<ProviderId>;
  /** The agents whose install has ended, until a newer harness list answers. */
  readonly ended: ReadonlySet<ProviderId>;
}

const NO_INSTALLS_SEEN: InstallsSeen = {
  blocked: new Set(),
  ended: new Set(),
};

/** `seen` after the host's providers list says that `blocked` cannot run. */
function installsSeen(
  seen: InstallsSeen,
  blocked: ReadonlySet<ProviderId>,
): InstallsSeen {
  if (
    blocked.size === seen.blocked.size &&
    [...blocked].every((harnessId) => seen.blocked.has(harnessId))
  )
    return seen;
  const ended = new Set(
    [...seen.ended, ...seen.blocked].filter(
      (harnessId) => !blocked.has(harnessId),
    ),
  );
  return { blocked, ended };
}

/**
 * The install of the agent the person picked: `downloading` while it downloads
 * on this host with nothing else to run it, and `held` from then until the
 * harness list knows that it ended. The host lists such an agent as
 * unavailable until it is installed, and the pack gate holds Send meanwhile,
 * so a held pick is kept rather than swapped for whichever agent is ready
 * first.
 *
 * A failed install holds nothing, whatever its `retryAtMs`: that is when the
 * host will accept another attempt, not when it makes one, which can be hours
 * later. The pick is swapped until a new download holds it again.
 *
 * An install ends on the providers list, while the swap reads the harness
 * list, which is re-read on its own slower clock. So which agents' installs
 * ended is kept for each host, and such an agent is held for as long as it is
 * the pick, until a harness list read begun after that answers: one already
 * under way can still say that the agent cannot run. Any other pick is not
 * held by it.
 */
function usePickedAgentInstall(input: {
  readonly store: ComposerToolbarStore;
  readonly hostId: string | null;
  readonly list: ProvidersListResponse | undefined;
  readonly harnessesQuery: Pick<
    SingleHostQueryResult<unknown>,
    "entryHash" | "refetch"
  >;
  readonly active: boolean;
}): { readonly downloading: boolean; readonly held: boolean } {
  const { store, hostId, list } = input;
  const presence = useSurfacePresence(input.active);
  const { entryHash, refetch } = input.harnessesQuery;
  const queryClient = use(QueryClientContext);
  const pickedHarnessId = useStore(store, (s) => s.values.selection.harnessId);
  const opencodeLine = useChatOpencodeLine();
  const blocking = useMemo(
    () =>
      new Map(
        [
          ...providerPackPreparingByHarnessId(
            list?.providers ?? [],
            opencodeLine,
          ),
        ].filter(([, preparing]) => providerPackBlocksExecution(preparing)),
      ),
    [list, opencodeLine],
  );
  const [seenByHost, setSeenByHost] = useState<
    ReadonlyMap<string | null, InstallsSeen>
  >(() => new Map());
  const stored = seenByHost.get(hostId) ?? NO_INSTALLS_SEEN;
  // A list not read yet says nothing of any install.
  const seen =
    list === undefined
      ? stored
      : installsSeen(stored, new Set(blocking.keys()));
  if (seen !== stored) setSeenByHost(new Map(seenByHost).set(hostId, seen));
  useEffect(() => {
    if (seen.ended.size === 0 || queryClient === undefined) return;
    return onReadAfterNow({
      queryClient,
      queryHash: entryHash,
      onAnswer: () =>
        setSeenByHost((latest) =>
          latest.get(hostId) === seen
            ? new Map(latest).set(hostId, { ...seen, ended: new Set() })
            : latest,
        ),
    });
  }, [seen, queryClient, hostId, entryHash]);
  // The list is read at once only while the pick waits for it. Other agents
  // wait for the next read that something else starts.
  const pickEnded = seen.ended.has(pickedHarnessId);
  useEffect(() => {
    if (!pickEnded || queryClient === undefined) return;
    return presence.during(() =>
      readNow({
        queryClient,
        queryHash: entryHash,
        refetch: () => void refetch(),
      }),
    );
  }, [seen, pickEnded, presence, queryClient, entryHash, refetch]);
  const downloading = blocking.get(pickedHarnessId)?.kind === "downloading";
  return { downloading, held: downloading || pickEnded };
}

/**
 * The selection's own account, and what this composer's computer's providers
 * list says about it. The store checks an account held off the seed's
 * against a new computer with it (`followSeedProfile`).
 */
function useSelectionOnList(
  store: ComposerToolbarStore,
  list: ProvidersListResponse | undefined,
): SelectionOnList {
  const harnessId = useStore(store, (s) => s.values.selection.harnessId);
  const profileId = useStore(store, (s) => s.values.selection.profileId);
  return useMemo(() => {
    const providerId = providerCliIdForHarness(harnessId);
    const profiles =
      providerId === null
        ? undefined
        : list?.providers.find((provider) => provider.providerId === providerId)
            ?.profiles;
    return {
      account: { harnessId, profileId },
      onList: accountOnList(
        profileId,
        profiles,
        removedProfilesForProvider(list, providerId),
        providerId !== null && list !== undefined,
      ),
    };
  }, [harnessId, profileId, list]);
}

interface ComposerToolbarDefaults {
  readonly permission: PermissionMode;
  readonly selection: HarnessModelSelection;
  readonly reasoning: ReasoningLevel;
  readonly serviceTier: ServiceTier;
  readonly ultracode: boolean;
}

/**
 * The models the store resolves its slug against, `undefined` until they
 * load. A Traycer pick sent to a sandbox lists the cloud catalog's: the host
 * this store reads may have Traycer off, or be the resting sandbox itself,
 * and neither says what the sandbox runs.
 */
function useToolbarModelsData(input: {
  readonly hostClient: HostClient<HostRpcRegistry> | null;
  readonly harnessId: ProviderId;
  readonly profileId: string | null;
  readonly activityEnabled: boolean;
  readonly cloudTraycer: boolean;
  readonly pack: NewBotPack | null;
}): {
  readonly models: ReadonlyArray<ModelOption> | undefined;
  readonly failed: boolean;
  readonly modelsQuery: SingleHostQueryResult<ListGuiAgentModelsResponse>;
} {
  const { hostClient, harnessId, profileId, activityEnabled, cloudTraycer } =
    input;
  // The default line is not a cache key. Avoid a second, unscoped
  // list request while the host is still identifying the engine.
  const discovering = discoveringPackLine(input.pack, harnessId);
  const hostLists = useListActivity(
    activityEnabled && !cloudTraycer && !discovering,
  );
  const cloudLists = useListActivity(activityEnabled && cloudTraycer);
  const modelsQuery = useGuiHarnessModelsQueryForClient(
    hostClient,
    harnessId,
    null,
    { profileId, ...hostLists, line: input.pack?.line ?? null },
  );
  const cloudModelsQuery = useSandboxTraycerModels(cloudLists.enabled);
  const selectedQuery = cloudTraycer ? cloudModelsQuery : modelsQuery;
  return {
    modelsQuery,
    models: cloudTraycer ? cloudModelsQuery.data : modelsQuery.data?.models,
    failed: selectedQuery.isError && selectedQuery.data === undefined,
  };
}

/**
 * The models the store resolves against once hidden model providers are taken
 * out, and whether they count as loaded.
 *
 * Which providers are hidden is known once `providers.list` answers on a host
 * whose line carries the list. Until then a catalog with provider groups
 * counts as still loading: resolving it early would confirm, and record, a
 * default whose provider turns out to be hidden. A host whose line has no
 * list, a read that failed, and a catalog without groups hide nothing, so
 * they never wait.
 *
 * A chat's own model stays listed when its provider is hidden, so the chat
 * keeps running on it. Anything the composer resolves by itself (a new
 * composer's default, a remembered model, the default of a provider switched
 * to) lands on a model that is still shown.
 */
function useShownToolbarModels(input: {
  readonly store: ComposerToolbarStore;
  readonly hostClient: HostClient<HostRpcRegistry> | null;
  readonly hostId: string | null;
  readonly harnessId: ProviderId;
  readonly modelsData: ReadonlyArray<ModelOption> | undefined;
  readonly activityEnabled: boolean;
  readonly seedIsAuthoritative: boolean;
}): {
  readonly models: ReadonlyArray<ModelOption>;
  readonly modelsLoaded: boolean;
} {
  const {
    store,
    hostClient,
    hostId,
    harnessId,
    modelsData,
    activityEnabled,
    seedIsAuthoritative,
  } = input;
  const providersQuery = useProvidersListForClient(
    hostClient,
    useListActivity(activityEnabled),
  );
  const providersListCarriesHidden = providersListReportsHiddenModelProviders(
    useHostMethodSchemaVersion(hostId, "providers.list"),
  );
  const hiddenModelProviders = useMemo(
    () =>
      hiddenModelProvidersForHarness(providersQuery.data?.providers, harnessId),
    [providersQuery.data, harnessId],
  );
  const visibilityPending =
    providersListCarriesHidden &&
    providersQuery.data === undefined &&
    !providersQuery.isError &&
    (modelsData?.some((model) => modelProviderGroupId(model) !== null) ??
      false);
  const rawSelection = useStore(store, (s) => s.values.selection);
  const chatModel = useMemo(
    () =>
      seedIsAuthoritative &&
      rawSelection.modelSlug.length > 0 &&
      modelsData !== undefined
        ? findSelectedModel(modelsData, rawSelection)
        : null,
    [seedIsAuthoritative, rawSelection, modelsData],
  );
  const models = useMemo(
    () =>
      visibilityPending
        ? EMPTY_MODELS
        : withoutHiddenModelProviders(
            modelsData ?? EMPTY_MODELS,
            hiddenModelProviders,
            chatModel,
          ),
    [visibilityPending, modelsData, hiddenModelProviders, chatModel],
  );
  // Explicit load status for the CURRENT `harnessId`'s models query, threaded to
  // the store so it can tell "loading" from "loaded empty" (the query is keyed
  // on `harnessId`, so `data` resets to undefined during a cross-harness switch
  // until the new harness's models land). Never inferred from `models.length`.
  return {
    models,
    modelsLoaded: modelsData !== undefined && !visibilityPending,
  };
}

export function sandboxRunTargetOf(
  staged: boolean,
  sendsToRestingSandbox: boolean,
): ComposerToolbarStoreState["sandboxRunTarget"] {
  if (sendsToRestingSandbox) return "resting";
  return staged ? "staged" : null;
}

function valuesFromSettingsSeed(
  settingsSeed: ChatRunSettings | null,
  defaults: ComposerToolbarDefaults,
): ComposerToolbarValues {
  if (settingsSeed === null) return defaults;
  return {
    permission: permissionFromChatRunSettings(settingsSeed),
    selection: selectionFromChatRunSettings(settingsSeed),
    reasoning: reasoningFromChatRunSettings(settingsSeed),
    serviceTier: serviceTierFromChatRunSettings(settingsSeed),
    ultracode: settingsSeed.ultracode,
  };
}
