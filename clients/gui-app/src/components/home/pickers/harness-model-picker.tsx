import type { ListGuiAgentModelsResponse } from "@traycer/protocol/host/index";
import { RunFolderContext } from "@/components/home/composer/run-folder-context-internal";
import type { SingleHostQueryResult } from "@/hooks/host/use-host-query";
import { isOpencodeFamilyHarness } from "@/lib/chat/opencode-line";
import type { OpencodeLine } from "@traycer/protocol/common/opencode-line";
import { currentNewBotPack } from "@/stores/composer/composer-toolbar-store";
import {
  useComputerLook,
  rememberComputerLook,
} from "@/components/chat/computer-model-look";
import { computerModelLookKey } from "@/lib/persist/keys";
import { useHostDirectoryEntry } from "@/hooks/host/use-host-directory-entry";
import { useRequesterHostId } from "@/hooks/host/use-requester-host-id";
import {
  useSavedModelLook,
  type ModelLookInput,
  type SavedModelLook,
} from "@/components/chat/chat-model-label";
import { useStore } from "zustand";
import { AsksAccessContext } from "@/components/chat/asks-access-context";
import { QueryClientContext } from "@tanstack/react-query";
import {
  useChatOpencodeLine,
  catalogOpencodeLineParam,
} from "@/hooks/harnesses/chat-opencode-line-context";
import {
  maxModeTooltipCopy,
  type MaxModeContext,
} from "@/components/home/data/model-max-mode";

import {
  PickerPopover,
  PickerPopoverTrigger,
} from "@/components/home/pickers/picker-popover";
import { HarnessModelPickerTriggerTooltip } from "@/components/home/pickers/harness-model-picker-trigger-tooltip";
import { Kbd } from "@/components/ui/kbd";
import { ShortcutHint } from "@/components/ui/shortcut-hint";
import { HarnessModelTrigger } from "@/components/home/pickers/harness-model-trigger";
import { useLayoutRegion } from "@/components/layout-editor/use-layout-region";
import { useComposerTileId } from "@/components/home/composer/composer-tile-hooks";
import {
  ComposerStagedSurfaceKeyContext,
  DraftSandboxPickerContext,
} from "@/components/composer/composer-staged-surface-key";
import {
  selectableServiceTiersForModel,
  selectedServiceTierOption,
  serviceTierControlForModel,
  standardServiceTierLabel,
  findReasoningOptionsForModel,
  findSelectedModel,
  modelDisplayLabel,
  type HarnessModelSelection,
  type HarnessOption,
  type ModelOption,
  type ProviderId,
  type ReasoningLevel,
  type ReasoningLevelOption,
} from "@/components/home/data/landing-options";
import {
  useDeferredStart,
  useListActivity,
  useSurfaceActivity,
} from "@/components/home/composer/surface-activity-hooks";
import { ListsAskedApartContext } from "@/components/home/composer/surface-activity-context-internal";
import { usePaneVisible } from "@/components/epic-tabs/pane-visibility-context";
import { useSurfacePresence } from "@/components/epic-tabs/surface-presence";
import {
  chipModelName,
  pickMemoryHost,
  type ComposerToolbarStore,
  type ComposerToolbarStoreState,
} from "@/stores/composer/composer-toolbar-store";
import type { ProviderTerminalLoginSurface } from "@/lib/providers/provider-terminal-login-surface";
import {
  commitProfileSelection,
  commitSelection,
} from "@/stores/composer/commit-selection";
import { useShallow } from "zustand/react/shallow";
import {
  selectLastProfileByHarness,
  useComposerHarnessMemoryStore,
} from "@/stores/composer/composer-harness-memory-store";
import { useOtherComposerProfiles } from "@/hooks/providers/use-signed-out-terminal-default-account";
import {
  harnessCatalogEntryNeedsRefresh,
  useGuiHarnessCatalogForClient,
  useGuiHarnessCommandsQuery,
  useGuiHarnessModelsQueryForClient,
  useGuiHarnessesQueryForClient,
  useRefreshHarnessCatalogForClient,
  type CatalogModelsError,
  type GuiHarnessCatalogEntry,
} from "@/hooks/harnesses/use-gui-harness-catalog";
import { useSandboxTraycerModels } from "@/hooks/sandboxes/use-sandbox-traycer-models-query";
import {
  buildAllHarnessModelRows,
  createModelRowSearchIndex,
  filterModelRows,
  flattenModelRowSections,
  sectionModelRowsByProviderRank,
  selectedModelRowId,
  type HarnessModelRow,
} from "@/components/home/data/harness-model-search";
import type { VirtuosoHandle } from "react-virtuoso";
import {
  use,
  useCallback,
  useEffect,
  useId,
  useImperativeHandle,
  memo,
  useMemo,
  useRef,
  type KeyboardEvent,
  type ReactElement,
  type ReactNode,
  type RefObject,
} from "react";
import { HarnessModelPickerPanel } from "@/components/home/pickers/harness-model-picker-panel";
import { PickerLocalSignIn } from "@/components/home/pickers/harness-model-picker-auth-line";
import { modelUltracodeOffered } from "@/components/home/data/model-ultracode";
import type { UltracodeFooterConfig } from "@/components/home/pickers/ultracode-footer-button";
import { useHarnessModelPickerState } from "@/components/home/pickers/harness-model-picker-state";
import {
  EMPTY_PREPARING_BY_HARNESS_ID,
  EMPTY_REMOVED_PROFILES_BY_HARNESS_ID,
  railEntryDegraded,
  railHarnessDegraded,
  removedProfilesForHarness,
  resolveActiveProfileForHarness,
  visibleRailEntries,
} from "@/components/home/pickers/harness-rail-providers";
import {
  providerPackBlocksExecution,
  providerPackPreparingByHarnessId,
  newBotRail,
  type ProviderPackPreparing,
  type NewBotPack,
} from "@/components/providers/provider-pack-readiness";
import { useProvidersEnsurePackForClient } from "@/hooks/providers/use-providers-ensure-pack-mutation";
import {
  profileDisplayLabel,
  removedProfilesForProvider,
  profileDropdownShown,
  resolvePickerProfilePin,
  type RemovedProviderProfile,
} from "@/components/providers/provider-profile-model";
import { unlistedProfilePinText } from "@/components/providers/profile-sync-copy";
import { usePickerLeaderScope } from "@/components/home/pickers/use-picker-leader-scope";
import { handleHarnessModelPickerKeyDown } from "@/components/home/pickers/harness-model-picker-keyboard";
import {
  deriveHarnessModelPickerPresentation,
  formatReasoningPosition,
  modelPickerLabel,
  pickerProfilePresentation,
  type HarnessModelPickerPresentation,
  type ReasoningStep,
} from "@/components/home/pickers/harness-model-picker-presentation";
import type {
  ReasoningFooterConfig,
  ServiceTierFooterConfig,
} from "@/components/home/pickers/harness-model-picker-footers";
import { useSystemTabModalActions } from "@/stores/tabs/use-system-tab-modal";
import { chatModelPickerSurfaceKey } from "@/lib/commands/active-model-picker-registry";
import { ComposerCallContext } from "@/components/layout/voice/composer-call-context";
import { useRegisterActiveModelPicker } from "@/hooks/command-palette/use-register-active-model-picker";
import { useShownChord } from "@/stores/settings/keybinding-store";
import {
  formatChordForDisplay,
  type ChordString,
} from "@/lib/keybindings/chord";
import { useRegionValue } from "@/lib/layout-overrides";
import type { ModelStyle, UltracodeStyle } from "@/lib/layout/layout-values";
import { useProvidersListForClient } from "@/hooks/providers/use-providers-list-query";
import { useProviderProfileEnablementPending } from "@/hooks/providers/use-providers-set-profile-enabled-mutation";
import { useHostClientForHostId } from "@/hooks/host/use-host-client-for-host-id";
import { useTooOldToConnectNotice } from "@/lib/bots-in-tasks/older-computer";
import { computerNameFromLabel } from "@/lib/host/host-name";
import {
  AsleepSandboxContext,
  useHostAsleep,
  useUnlessAsleep,
} from "@/lib/host/asleep-sandbox-context";
import type { HostQueryResult } from "@/hooks/host/use-host-query";
import {
  useReactiveHostReadiness,
  type ReactiveHostReadiness,
} from "@/hooks/host/use-reactive-host-readiness";
import { providersListQueryKey } from "@/lib/query-keys/providers-query-keys";
import {
  hostLabelAtSentenceStart,
  useHostReachability,
  type HostReachability,
} from "@/hooks/agent/use-host-reachability";
import { UNKNOWN_HOST_PLACEHOLDER } from "@/lib/host/constants";
import { useCoarsePointer } from "@/hooks/ui/use-coarse-pointer";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { HostRpcRegistry } from "@/lib/host";
import {
  EMPTY_PROVIDER_STATE_BY_HARNESS_ID,
  providerStateByHarnessIdFromProviderStates,
  resolveCreateProfileGate,
  useCreateProfileHostIsLocal,
} from "@/components/home/pickers/harness-model-picker-create-profile-gate";
import type { GuiHarnessId } from "@traycer/protocol/host/index";
import type {
  ProviderCliState,
  ProviderProfile,
  ProvidersListResponse,
} from "@traycer/protocol/host/provider-schemas";
import {
  guiHarnessIdToProviderId,
  providerIdToGuiHarnessId,
  sortGuiHarnessesByProviderOrder,
} from "@/lib/provider-ordering";
import {
  isHarnessRowSignedOut,
  isProviderAmbientAuthenticated,
  isProviderAmbientSignedOut,
} from "@/lib/providers/provider-ambient-auth";
import { isProviderSignedOutCatalogError } from "@/lib/providers/provider-signed-out-catalog-error";
import type { ProfileRowAdmission } from "@/components/providers/provider-profile-model";
import {
  paneActivationDeferProps,
  runAfterPaneActivationFocusIntent,
  usePaneActivationFocusIntent,
} from "@/components/epic-canvas/pane-activation";
import { useAuthStore, type EpicShareableTeam } from "@/stores/auth/auth-store";
import { namedAccountRefusal } from "@/lib/traycer-accounts/traycer-account-hint";
import {
  namedTraycerAccount,
  traycerAccountRow,
  type TraycerAccounts,
} from "@/lib/traycer-accounts/traycer-accounts";
import { withoutHiddenModelProviderRows } from "@/lib/providers/provider-hidden-model-providers";
import { isClaudeDefaultModel } from "@traycer/protocol/host/agent/gui/model-slug-resolution";
import { useAwaitsHostOnStartPage } from "@/components/layout/host-readiness-controller-context";
import { HOST_PROGRESS_IDLE_HEADING } from "@/lib/host/host-progress-copy";

export type { ReasoningFooterConfig, ServiceTierFooterConfig };

const EMPTY_MODELS: ReadonlyArray<ModelOption> = [];
const EMPTY_COMMANDS_WORKING_DIRECTORIES: ReadonlyArray<string> = [];
const EMPTY_PROFILES_BY_HARNESS_ID: ReadonlyMap<
  GuiHarnessId,
  ReadonlyArray<ProviderProfile>
> = new Map();

/**
 * What a surface that is not a composer supplies to host this picker - a
 * Settings control that edits a stored selection instead of configuring a
 * turn. Every composer surface passes `null` and gets none of it.
 *
 * Beyond its fields, a non-null embedding also means the picker draws no
 * tooltip around the face (the face is the surface's), and that closing the
 * panel leaves focus to Radix, which returns it to the face instead of running
 * the composer's close hand-off (`focusRegisteredActiveComposer()`), which
 * could pull an active chat composer to the front.
 *
 * Pass a stable object: the picker is memoized and its commit callbacks
 * depend on these fields.
 */
export interface HarnessModelPickerEmbedding {
  /** The chip's face. It is the `PopoverTrigger`'s child, so it forwards ref
   *  and props. */
  readonly trigger: ReactElement;
  /**
   * The model a provider switch commits: a rail click, ⌘-digit, or an account
   * picked on a provider that is not the current one. `""` means that
   * provider's catalog default once it loads. Replaces the composer's
   * remembered-model lookup (`commitSelection`'s `null` lever), so a switch
   * never lands on the model last used in a chat.
   */
  readonly providerSwitchModel: (harnessId: ProviderId) => string;
  /**
   * Whether the picker lists a provider at all: its rail entry, its models in
   * a search, its ⌘-digit. `null` lists every provider the host has.
   */
  readonly listsHarness: ((harness: HarnessOption) => boolean) | null;
  /** Whether the list checks the store's selection as the chosen row. */
  readonly selectionMarked: boolean;
  /** The picker fills this with a function that opens it, the same path a
   *  trigger click takes, and clears it on unmount. */
  readonly openRef: RefObject<(() => void) | null>;
  /**
   * The picker fills this with a function that closes it, and clears it on
   * unmount; `null` for a surface that never closes it itself. A surface whose
   * footer commits something (the routing chooser's confirm) closes the
   * popover once that lands.
   */
  readonly closeRef: RefObject<(() => void) | null> | null;
  /**
   * The picker fills this with a function that moves its browsed rail - the
   * provider and the account its profile dropdown names - to the store's
   * current selection, and clears it on unmount. It touches nothing else: the
   * search, the keyboard-active row and the list stay as they are, where
   * `openRef` would start the popover over. For a surface whose store moves
   * under an OPEN picker by something other than the picker's own clicks (the
   * routing chooser following a late listing answer); a call while closed
   * only sets what the next open copies from the selection anyway.
   *
   * `null` for a surface whose store only the picker moves while it is open;
   * the picker then fills nothing. A composer passes no embedding at all, so
   * it never reaches this.
   */
  readonly followSelectionRef: RefObject<(() => void) | null> | null;
  /**
   * Called with every change of the popover's VISIBLE open state - a trigger
   * click, `openRef`, an outside click, Escape, the jump to provider settings,
   * the surface going inactive. Not only the popover's own `onOpenChange`:
   * several of those close through the reducer directly, and a surface that
   * holds something while the picker is open (a routing hold) must hear every
   * close. `null` when nothing listens.
   */
  readonly onOpenChange: ((open: boolean) => void) | null;
  /**
   * Rendered at the foot of the popover, under the effort footer; `null` for
   * none. The popover grows by its height rather than taking it from the list.
   */
  readonly footer: ReactNode | null;
}

/** `ActiveModelPickerController.openForHarness`, for a surface's own ref. */
export type OpenForHarness = (harnessId: GuiHarnessId) => void;

interface HarnessModelPickerProps {
  readonly openForHarnessRef?: RefObject<OpenForHarness | null>;
  readonly presentation?: boolean;
  readonly maxModeContext: MaxModeContext;
  /** Per-composer toolbar store; the picker subscribes to the selection /
   *  reasoning / service-tier slices and dispatches through its actions. */
  store: ComposerToolbarStore;
  /** Render the Fast-mode (service tier) footer. */
  withServiceTier: boolean;
  /**
   * Render the thinking-effort footer. Every composer surface shows it. A
   * surface whose choice has no effort to carry hides it - a Settings judge
   * pick, for one, persists `(harness, model, profile)` and its request carries
   * no reasoning effort, so the control would take a choice and silently drop
   * it.
   */
  withReasoning: boolean;
  /** Per-chat control: false for bot and Settings selectors. */
  withUltracode: boolean;
  disabled: boolean;
  /**
   * When true, this picker registers as the active composer's toggle target
   * (the `composer.model-picker.toggle` shortcut + the palette's "Change model…"
   * command act on it) while its surface is active and it isn't disabled. The
   * main composer toolbar passes `true`; fork / add-node
   * dialog pickers pass `false` so the global shortcut never targets them.
   */
  registerActivation: boolean;
  /**
   * The host "Add a profile" creates on - the id of the picker's owning
   * tab, or `null` when this picker isn't bound to any tab yet (landing
   * composer, add-node dropdown), meaning the app-wide default host applies.
   * A tab-bound surface (the chat composer, fork dialogs) MUST pass its own
   * tab's host id here: the add-profile flow mounts globally, outside any
   * `<TabHostProvider>`, so without this it would silently create the
   * profile against the renderer-default host even when the composer itself
   * runs turns on a different one (the tab-host-binding rule).
   */
  createProfileHostId: string | null;
  /**
   * The exact host where the next run executes - the composer's target host
   * (a tab's bound host, a fork dialog's fixed host, the new-conversation
   * modal's pinned host), or `null` for a surface that follows the app-wide
   * default (the landing composer). EVERYTHING this picker offers resolves
   * against it: the harness rail, provider/profile state, the model rows, the
   * commands prewarm, the pack retry, the catalog refresh and the usage
   * comparison - so what the user picks is what the run will actually see. It
   * is explicit so none of those can silently fall back to the
   * renderer-default host while the composer is bound elsewhere.
   */
  runTargetHostId: string | null;
  /**
   * Where a provider's setup terminal lands when the picker's setup CTA
   * starts one - the epic (and view) this picker's composer lives in, or the
   * landing page whose terminal panel should open. Named by the composer,
   * never inferred: the same session is visible on exactly one surface.
   * `null` for a surface with no terminal to open into (fork dialogs, the
   * add-node menu, the in-epic new-conversation modal); the CTA then shows
   * the steps without the button. See the type's doc for the modal case.
   */
  terminalLoginSurface: ProviderTerminalLoginSurface | null;
  /** Forwarded to `HarnessModelTrigger`; see its `labelDisplay`. */
  labelDisplay: "responsive" | "model-only";
  /**
   * Per-row admission override for the active provider's profile strip,
   * keyed by `profileCommitId`: a disabled row renders its reason as a
   * tooltip. `null` overrides no row.
   */
  profileAdmission: ReadonlyMap<string | null, ProfileRowAdmission> | null;
  /**
   * `null` on every composer surface, which then behaves exactly as it always
   * has. Non-null only for a surface that hosts the picker without being a
   * composer; see `HarnessModelPickerEmbedding`.
   */
  embedding: HarnessModelPickerEmbedding | null;
}

/**
 * Whether ⌥+digit has anything to set: a surface with an effort axis whose
 * selected model actually exposes levels. A surface with no axis at all
 * (`withReasoning: false`, so a `null` footer) arms nothing.
 */
function reasoningFooterActionable(
  footer: ReasoningFooterConfig | null,
): boolean {
  return footer !== null && footer.options.length > 0 && !footer.disabled;
}

/**
 * The effort footer's config, or `null` for a surface with no effort axis.
 *
 * `null` under `withReasoning: false` rather than a disabled config: every
 * consumer already treats null as "this surface has no effort axis" - the
 * footer disappears, the trigger and tooltip drop their effort label, and the
 * ⌥-digit leader scope stands down - which is exactly what a surface with no
 * effort to carry needs. A disabled-but-present config would still print an
 * effort on the trigger.
 */
function buildReasoningFooter(input: {
  readonly withReasoning: boolean;
  readonly value: ReasoningLevel;
  readonly options: ReadonlyArray<ReasoningLevelOption>;
  readonly selectedModel: ModelOption | null;
  readonly onChange: (next: ReasoningLevel) => void;
}): ReasoningFooterConfig | null {
  if (!input.withReasoning) return null;
  return {
    value: input.value,
    options: input.options,
    disabled: hasNoReasoningLevels(input.selectedModel, input.options),
    onChange: input.onChange,
  };
}

function isModelHotspotInteractive(
  registerActivation: boolean,
  activityEnabled: boolean,
): boolean {
  return registerActivation && activityEnabled;
}

function maxModeRowContextKind(
  context: MaxModeContext,
): MaxModeContext["kind"] {
  if (context.kind === "chat" && context.tuple === null) return "none";
  return context.kind;
}

function maxModeLabel(required: boolean): string | null {
  return required ? maxModeTooltipCopy() : null;
}

/**
 * The Chat-only row and trigger indicator share one view of saved intent and
 * catalog availability. Transport capability disables the row's interaction;
 * it never clears the request or removes the row from an applicable surface.
 */
function useUltracodePickerControls(
  store: ComposerToolbarStore,
  withUltracode: boolean,
  selection: HarnessModelSelection,
  models: {
    readonly selected: ModelOption | null;
    readonly listed: ModelOption | null;
    readonly saved: SavedModelLook | null;
  },
): {
  readonly footer: UltracodeFooterConfig | null;
  readonly requested: boolean;
  /** How the chip draws the request (Layout ▸ Model ▸ Ultracode), or `null`. */
  readonly chip: UltracodeStyle | null;
} {
  const selectedModel = models.selected;
  const ultracodeStyle = useRegionValue("model", "ultracodeStyle");
  const ultracode = useStore(store, (state) => state.ultracode);
  const carried = useStore(store, (state) => state.catalog.ultracodeCarried);
  const offered = useStore(store, (state) =>
    state.catalog.modelsLoaded &&
    !state.selectionHealedForDisplay &&
    state.selection.harnessId === state.values.selection.harnessId
      ? modelUltracodeOffered(state.selectedModel)
      : undefined,
  );
  const onChange = useStore(store, (state) => state.setUltracode);
  const requested =
    withUltracode &&
    ultracode &&
    (offered ?? modelUltracodeOffered(models.saved?.model ?? null)) === true;
  return {
    requested,
    chip: requested ? ultracodeStyle : null,
    footer:
      withUltracode && selection.harnessId === "claude"
        ? {
            requested: ultracode,
            carried,
            offered,
            modelLabel: modelPickerLabel(
              selection,
              selectedModel === null
                ? selection.modelSlug
                : modelDisplayLabel(selectedModel),
              models.listed,
            ),
            onChange,
          }
        : null,
  };
}

function useNewBotLookKeys(input: {
  pack: NewBotPack | null | undefined;
  requester: string | null;
  target: string;
  selection: ModelLookInput["selection"];
}) {
  const { pack, requester, target } = input;
  const { harnessId, profileId } = input.selection;
  const host = useHostDirectoryEntry(pack ? target : null);
  const bound = useChatOpencodeLine();
  const key =
    pack &&
    requester &&
    host &&
    (host.kind === "local" ||
      (host.owner?.kind === "user" && host.owner.id === requester))
      ? computerModelLookKey(
          requester,
          host.hostId,
          JSON.stringify([
            harnessId,
            profileId,
            catalogOpencodeLineParam(harnessId, bound ?? pack.line),
          ]),
        )
      : null;
  // Before line discovery we can show the last default's label. Once
  // discovered, only that line can supply it.
  const defaultKey =
    key && requester && bound === null && pack?.line
      ? computerModelLookKey(
          requester,
          target,
          JSON.stringify([harnessId, profileId, {}]),
        )
      : null;
  return { key, defaultKey };
}

function useRailPacks(
  store: ComposerToolbarStore,
  data: ProvidersListResponse | undefined,
  line: OpencodeLine | null,
) {
  const filtered = useStore(store, (s) => s.catalog.newBotRetry);
  return useMemo(() => {
    if (!data) return { rows: EMPTY_PREPARING_BY_HARNESS_ID, targets: null };
    if (filtered !== undefined)
      return newBotRail(data.providers, filtered, line);
    return {
      rows: providerPackPreparingByHarnessId(data.providers, line),
      targets: null,
    };
  }, [data, filtered, line]);
}
function useNewBotChip(store: ComposerToolbarStore, targetHostId: string) {
  const pack = useStore(store, (state) =>
    currentNewBotPack(state, targetHostId),
  );
  const waiting = useStore(
    store,
    (state) => state.catalog.waitingForPack === true,
  );
  return { pack, waiting, line: pack?.line ?? null };
}
function chipPackStatus(pack: NewBotPack | null, waiting: boolean) {
  return waiting && pack?.pending && pack.preparing
    ? pack.preparing.kind
    : null;
}

// A side prompt can use a different line than its parent chat.
function canUseChatLook(
  look: SavedModelLook,
  bound: OpencodeLine | null,
  harnessId: HarnessModelSelection["harnessId"],
) {
  return (
    look.waiting && (bound !== null || !isOpencodeFamilyHarness(harnessId))
  );
}

/** How the chip draws the pick until its computer's lists have it. */
function useChipLook(
  store: ComposerToolbarStore,
  pick: Parameters<typeof pickerProfilePresentation>[0],
  answers: Pick<
    ModelLookInput,
    | "target"
    | "catalog"
    | "placeholder"
    | "accountAnswered"
    | "accountPending"
    | "accountFailed"
    | "accountAt"
    | "catalogAt"
    | "requester"
  > & {
    readonly pack: NewBotPack | null | undefined;
    readonly waiting: boolean;
  },
): {
  /** `null` for a sandbox's pick, which `chipModelName` names. */
  readonly savedLook: SavedModelLook | null;
  readonly heldModelName: string;
} {
  const account = useMemo(
    () => pickerProfilePresentation(pick).profileAccentDot,
    [pick],
  );
  const look = useSavedModelLook({
    ...answers,
    placeholder: answers.waiting || answers.placeholder,
    edited: useStore(store, (s) => s.pendingSettingsEmit),
    selection: pick.selection,
    raw: useStore(store, (s) => s.values.selection),
    account,
  });
  // Share the chat chip's display-only name. Never reuse another computer,
  // account or engine's label, or treat this as evidence the model can run.
  const { pack, waiting } = answers;
  const { harnessId, modelSlug } = pick.selection;
  const { requester, catalogAt } = answers;
  const { key, defaultKey } = useNewBotLookKeys({
    pack,
    requester,
    target: answers.target,
    selection: pick.selection,
  });
  const previous = useComputerLook(waiting ? key : null);
  const row =
    key &&
    !waiting &&
    !answers.placeholder &&
    answers.catalog?.harnessId === harnessId
      ? answers.catalog.models.find((model) => model.slug === modelSlug)
      : undefined;
  useEffect(() => {
    if (key && row && catalogAt) {
      const display = {
        slug: modelSlug,
        label: modelDisplayLabel(row),
        catalogAt,
        account: null,
        accountAt: 0,
      };
      rememberComputerLook(key, display);
      if (defaultKey) rememberComputerLook(defaultKey, display);
    }
  }, [defaultKey, key, row, modelSlug, catalogAt]);
  const sandboxName = useStore(store, (s) =>
    s.sandboxRunTarget === null ? null : chipModelName(s),
  );
  const held = useStore(store, (state) => {
    const label = state.handoffLabel;
    return label?.hostId === answers.target &&
      label.harnessId === harnessId &&
      label.modelSlug === state.values.selection.modelSlug &&
      (!modelSlug || modelSlug === label.modelSlug)
      ? label
      : null;
  });
  const bound = useChatOpencodeLine();
  if (held) {
    return {
      savedLook: { name: held.name, model: null, waiting: true, account: null },
      heldModelName: held.name,
    };
  }
  if (waiting) {
    const own = canUseChatLook(look, bound, harnessId);
    const name =
      previous?.names.find((model) => model.slug === modelSlug)?.label ??
      (own ? look.name : modelSlug);
    return {
      savedLook: own
        ? look
        : { name, model: null, waiting: true, account: null },
      heldModelName: name,
    };
  }
  return sandboxName === null
    ? { savedLook: look, heldModelName: look.name }
    : { savedLook: null, heldModelName: sandboxName };
}

function accountRead(input: {
  readonly providersQuery: HostQueryResult<ProvidersListResponse>;
  readonly runTargetReadiness: ReactiveHostReadiness;
  readonly runTargetReachability: HostReachability;
  readonly targetHostId: string;
  readonly ownTarget: boolean;
  readonly activityEnabled: boolean;
  readonly readsTarget: boolean;
  readonly available: boolean;
}) {
  const {
    providersQuery,
    runTargetReadiness,
    runTargetReachability,
    targetHostId,
  } = input;
  return {
    accountAnswered: providersQuery.data !== undefined,
    requester:
      input.ownTarget && runTargetReadiness.hostId === targetHostId
        ? runTargetReadiness.requestContextUserId
        : null,
    accountPending:
      input.activityEnabled &&
      input.readsTarget &&
      input.available &&
      runTargetReachability.status === "reachable" &&
      runTargetReadiness.canExecute &&
      !providersQuery.computerNeeded &&
      providersQuery.isPending &&
      providersQuery.isFetching &&
      providersQuery.failureCount === 0,
    accountFailed:
      providersQuery.isError ||
      providersQuery.failureCount > 0 ||
      providersQuery.computerNeeded ||
      runTargetReachability.status === "unreachable",
    accountAt: providersQuery.isPlaceholderData
      ? 0
      : providersQuery.dataUpdatedAt,
  };
}

function previousSignIn(open: boolean, look: SavedModelLook | null) {
  return open ? null : (look?.lastSignIn ?? null);
}

function usePickerSurfaceKey(): string | null {
  const staged = use(ComposerStagedSurfaceKeyContext);
  const chat = use(ComposerCallContext);
  return staged ?? (chat === null ? null : chatModelPickerSurfaceKey(chat));
}

function HarnessModelPickerImpl(props: HarnessModelPickerProps) {
  const {
    store,
    maxModeContext,
    withServiceTier,
    withReasoning,
    withUltracode,
    disabled,
    registerActivation,
    createProfileHostId,
    runTargetHostId,
    terminalLoginSurface,
    embedding,
  } = props;
  const activityEnabled = useSurfaceActivity();
  const lists = useListActivity(activityEnabled);
  const presence = useSurfacePresence(activityEnabled);
  const paneActivationFocusIntent = usePaneActivationFocusIntent();
  const tileId = useComposerTileId();
  const hostStarting = useLandingModelPickerHostStarting(embedding, tileId);
  const selection = useStore(store, (s) => s.selection);
  const defaultsAccount = useStore(
    store,
    (s) => s.catalog.defaultsSignedOutAccount === true,
  );
  const profileHostId = useStore(
    store,
    (s) => s.catalog.hostId ?? runTargetHostId,
  );
  const accountChosen = useStore(store, (s) => s.accountChosen);
  const explicitProfileByHarness = useComposerHarnessMemoryStore(
    (state) => state.lastExplicitProfileByHarness,
  );
  const selectedModel = useStore(store, (s) => s.selectedModel);
  const reasoning = useStore(store, (s) => s.reasoning);
  const serviceTier = useStore(store, (s) => s.serviceTier);
  const setReasoning = useStore(store, (s) => s.setReasoning);
  const setServiceTier = useStore(store, (s) => s.setServiceTier);
  // The picker is the footer configs' only consumer, so they are derived here.
  const reasoningOptions = useMemo(
    () => findReasoningOptionsForModel(selectedModel),
    [selectedModel],
  );
  // Service-tier preference is intentionally NOT normalized here. The store's
  // `serviceTier` is the user's sticky preference; the wire filter lives in
  // the codex-adapter at thread/start. Normalizing in the UI would race the
  // models query AND cause remembered composer settings to overwrite the
  // preference with the wire value.
  const serviceTierFooter = useMemo<ServiceTierFooterConfig | null>(
    () =>
      withServiceTier
        ? {
            selectedModel,
            value: serviceTier,
            onChange: setServiceTier,
          }
        : null,
    [selectedModel, serviceTier, setServiceTier, withServiceTier],
  );
  const idPrefix = useId();
  const listboxId = `${idPrefix}-model-listbox`;
  const {
    query,
    activeProviderId,
    browsedProfiles,
    activeRowId,
    hoveredRowId,
    openVersion,
    visibleOpen,
    handleOpenChange,
    handleQueryChange,
    setActiveRailEntry,
    setActiveRowId,
    setHoveredRowId,
    closeOnly,
  } = useHarnessModelPickerState(selection.harnessId, profileHostId, disabled);
  const sandboxPick = useSandboxTraycerPick(store, selection.harnessId);
  const openForHarness = useOpenHarnessModels(
    props.openForHarnessRef,
    handleOpenChange,
    setActiveRailEntry,
  );
  useEmbeddingOpenHandle(embedding, handleOpenChange);
  useEmbeddingCloseHandle(embedding, closeOnly);
  useEmbeddingFollowSelectionHandle(embedding, store, setActiveRailEntry);
  const seams = embeddingSeams(embedding);
  useReportedOpenState(visibleOpen, seams.onOpenChange);
  const reasoningFooter = useMemo<ReasoningFooterConfig | null>(
    () =>
      buildReasoningFooter({
        withReasoning,
        value: reasoning,
        options: reasoningOptions,
        selectedModel,
        onChange: setReasoning,
      }),
    [reasoning, reasoningOptions, selectedModel, setReasoning, withReasoning],
  );
  const inputRef = useRef<HTMLInputElement | null>(null);
  const coarsePointer = useCoarsePointer();
  const listRef = useRef<VirtuosoHandle | null>(null);
  const { openSettings } = useSystemTabModalActions();

  useEffect(() => {
    if (!visibleOpen) return;
    return presence.whileAway(() =>
      runAfterPaneActivationFocusIntent(paneActivationFocusIntent, closeOnly),
    );
  }, [closeOnly, paneActivationFocusIntent, presence, visibleOpen]);

  // The composer's target host, resolved ONCE here and threaded into every
  // catalog/provider read below. `useHostClientForHostId` pins a non-null id
  // to a requester for that exact host (even when it currently matches the
  // app-wide default, so a later default-host switch can't move this picker
  // out from under its composer); `null` follows the mutable app-wide default,
  // which is the landing composer's own host by construction.
  const runTargetClient = useHostClientForHostId(runTargetHostId);
  const targetHostId =
    runTargetClient?.getActiveHostId() ??
    runTargetHostId ??
    UNKNOWN_HOST_PLACEHOLDER;
  const { pack, waiting, line } = useNewBotChip(store, targetHostId);
  const harnessesQuery = useGuiHarnessesQueryForClient(runTargetClient, lists);
  const providersQuery = useProvidersListForClient(runTargetClient, lists);
  const newerSignedInHarnessIds = useMemo(
    () =>
      new Set(
        providersQuery.dataUpdatedAt >= harnessesQuery.dataUpdatedAt
          ? providersQuery.data?.providers
              .filter(isProviderAmbientAuthenticated)
              .map((provider) => providerIdToGuiHarnessId(provider.providerId))
          : undefined,
      ),
    [
      harnessesQuery.dataUpdatedAt,
      providersQuery.data,
      providersQuery.dataUpdatedAt,
    ],
  );
  // Managed-pack readiness, from the SAME `providers.list` response the rail
  // already reads for degraded/profile state - no extra query, no extra poll.
  const opencodeLine = useChatOpencodeLine();
  const { rows: preparingByHarnessId, targets } = useRailPacks(
    store,
    providersQuery.data,
    opencodeLine,
  );
  // Client-scoped on purpose: the rail renders the RUN-TARGET host's providers
  // (`providersQuery` above), so the retry must reach that same host. Going
  // through `useHostClient()` instead would bind the retry to whatever host
  // the surrounding tree happens to provide - a different host than the row
  // the user clicked.
  const ensurePack = useProvidersEnsurePackForClient(
    runTargetClient,
    undefined,
  );
  const ensurePackMutate = ensurePack.mutate;
  // A real user gesture on a failed provider tab. Reaching the host through `providers.ensurePack` is
  // what marks the retry user-initiated, which clears the pack's backoff and
  // takes the one arm allowed to quarantine an unverifiable version dir.
  // The rail speaks GUI harness ids (`claude`); the wire speaks provider ids
  // (`claude-code`). Map explicitly rather than letting the two vocabularies
  // meet. `guiHarnessIdToProviderId` is total over the harness catalog, so the
  // null branch is unreachable for any id the rail can render - but it is a
  // real return value, and inventing an id to satisfy the type would be worse
  // than doing nothing.
  const handleRetryPack = useCallback(
    (harnessId: ProviderId) => {
      if (hostStarting) return;
      const providerId = guiHarnessIdToProviderId(harnessId);
      if (providerId === null) return;
      const target = targets?.get(harnessId);
      if (target === null) return;
      ensurePackMutate(
        target === undefined ? { providerId } : { providerId, pack: target },
      );
    },
    [ensurePackMutate, hostStarting, targets],
  );
  // The same accounts the composer resolves its own against.
  const traycerAccounts = useStore(store, (s) => s.catalog.traycerAccounts);
  const teams = useAuthStore((s) => s.shareableTeams);
  const profilesByHarnessId = useMemo(
    () =>
      withTraycerAccounts(
        providersQuery.data === undefined
          ? EMPTY_PROFILES_BY_HARNESS_ID
          : profilesByHarnessIdFromProviderStates(
              providersQuery.data.providers,
            ),
        { accounts: traycerAccounts, selection, teams },
      ),
    [providersQuery.data, traycerAccounts, selection, teams],
  );
  const unlistedPayer = namedAccountRefusal(selection, traycerAccounts);
  const profileAdmission = useMemo(
    () =>
      unlistedPayer === null
        ? props.profileAdmission
        : new Map([
            ...(props.profileAdmission ?? []),
            [selection.profileId, { disabled: true, reason: unlistedPayer }],
          ]),
    [props.profileAdmission, selection.profileId, unlistedPayer],
  );
  const removedProfilesByHarnessId = useMemo(
    () =>
      providersQuery.data === undefined
        ? EMPTY_REMOVED_PROFILES_BY_HARNESS_ID
        : removedProfilesByHarnessIdFromList(providersQuery.data),
    [providersQuery.data],
  );
  // The create-profile gate's capability data must come from the SAME host
  // the add-profile flow will target - `ProviderProfileAddFlowHost` resolves
  // its client from this exact prop via `useHostClientForHostId`. Every caller
  // today passes the same id for `createProfileHostId` and `runTargetHostId`
  // (so this shares `providersQuery`'s cache slot), but the two remain
  // separately resolved: the gate must agree with the host that receives
  // `providers.startLogin`, whatever host the rail happens to render.
  const createProfileClient = useHostClientForHostId(createProfileHostId);
  const createProfileProvidersQuery = useProvidersListForClient(
    createProfileClient,
    lists,
  );
  const createProfileStateByHarnessId = useMemo(
    () =>
      createProfileProvidersQuery.data === undefined
        ? EMPTY_PROVIDER_STATE_BY_HARNESS_ID
        : providerStateByHarnessIdFromProviderStates(
            createProfileProvidersQuery.data.providers,
          ),
    [createProfileProvidersQuery.data],
  );
  const createProfileHostIsLocal =
    useCreateProfileHostIsLocal(createProfileHostId);
  // Not gated on `activityEnabled`: the query's own `enabled`/`subscribed`
  // already release the observer, and `enabled:false` keeps the cache. Blanking
  // this list on blur only blanked the trigger a background split pane still
  // shows - the harness label falls back to the raw provider id, and
  // `selectedHarnessAvailable` reads false. The refetch gate below keeps its
  // `activityEnabled` term, so nothing inactive fetches.
  const harnesses = useMemo(
    () =>
      harnessesQuery.data === undefined
        ? []
        : orderModelPickerHarnesses(
            listedHarnesses(seams.listsHarness, harnessesQuery.data.harnesses),
            newerSignedInHarnessIds,
          ),
    [harnessesQuery.data, newerSignedInHarnessIds, seams.listsHarness],
  );
  const selectedHarness = harnesses.find(
    (harness) => harness.id === selection.harnessId,
  );
  const selectedHarnessAvailable = selectedHarness?.available === true;
  // Shared gate for every intent-edge refetch below (models AND the commands
  // prewarm): mirrors `selectedModelsQuery`'s own `enabled`. TanStack's
  // imperative `.refetch()` ignores `enabled` - it runs the queryFn
  // regardless - so an unguarded refetch here would still spawn a server (or
  // hit a disabled provider's `listModels`/`listCommands`) for a harness the
  // user disabled or that isn't available. `harness-runtime.ts`'s
  // `prewarmCatalog` re-checks provider enablement for the same reason.
  const readsTarget = useUnlessAsleep(targetHostId, activityEnabled);
  const selectedHarnessRefetchGate =
    readsTarget &&
    hostAnswersSelectedHarness(selectedHarnessAvailable, sandboxPick);
  const selectedModelsQuery = useGuiHarnessModelsQueryForClient(
    runTargetClient,
    selection.harnessId,
    null,
    {
      profileId: selection.profileId,
      line,
      enabled: useListActivity(selectedHarnessRefetchGate).enabled,
      subscribed: lists.subscribed,
    },
  );
  const runFolderModels = useRunFolderModels({
    client: runTargetClient,
    selection,
    staged: sandboxPick.target === "staged",
    enabled: selectedHarnessRefetchGate,
    subscribed: lists.subscribed,
  });
  // Traycer, OpenRouter and Hugging Face fetch their model catalogs over
  // remote HTTP, so
  // `selectedModelsQuery` never touches their managed OpenCode server - only
  // `listCommands` (or chat) does. The intent edges below therefore also
  // refetch this harness's commands purely to prewarm that server; the
  // returned catalog itself is unused here (the composer owns rendering
  // commands). The picker isn't scoped to any working directory, and an empty
  // `workingDirectories` still reaches the adapter/server - every adapter's
  // `listCommands` falls back to a single `{ workingDirectory: null }`
  // request when given none - so it's the simplest correct shape for a
  // prewarm-only call.
  //
  // Held permanently disabled (and unsubscribed - nothing here renders its
  // result) so the ONLY thing that can ever fire it is the guarded
  // `runSelectedHarnessIntentRefetch` below. `enabled: true` would let
  // TanStack fetch it on mount and on other automatic triggers - i.e. spawn a
  // provider's server outside an intent edge and outside that guard.
  // `.refetch()` ignores `enabled` (the same quirk the guard exists to
  // contain), so the intent edges still drive it. Issued against the
  // run-target host: that is the host whose server the run will use, so it is
  // the one worth prewarming.
  const selectedCommandsQuery = useGuiHarnessCommandsQuery(
    runTargetClient,
    selection.harnessId,
    EMPTY_COMMANDS_WORKING_DIRECTORIES,
    {
      profileId: selection.profileId,
      enabled: false,
      subscribed: false,
    },
  );
  // Latest-ref indirection: a `UseQueryResult` is a fresh object every render,
  // and `selectedHarnessRefetchGate` must be read at the moment the intent
  // effects below actually fire rather than captured as a stale closure from
  // whenever `visibleOpen`, `selection.harnessId`, or `selection.profileId`
  // last changed. None of those query results or the gate is a dependency of
  // the intent effects. Adding the gate as a dependency
  // would re-run them on every gate flip, not just on an actual open/selection
  // edge. This effect has no dependency array, so it re-syncs after every
  // render and is declared BEFORE the intent effects: React runs effects in
  // declaration order, so on the render where the user picks a new harness or
  // profile the refs already point at that selection's queries by the time the
  // selection edge fires.
  const selectedModelsQueryRef = useRef(selectedModelsQuery);
  const runFolderModelsRef = useRef(runFolderModels);
  const selectedCommandsQueryRef = useRef(selectedCommandsQuery);
  const asksAccess = use(AsksAccessContext);
  const selectedHarnessRefetchGateRef = useRef(selectedHarnessRefetchGate);
  const presenceRef = useRef(presence);
  useEffect(() => {
    selectedModelsQueryRef.current = selectedModelsQuery;
    runFolderModelsRef.current = runFolderModels;
    selectedCommandsQueryRef.current = selectedCommandsQuery;
    // Reading a harness's commands starts it, which waits for the chat's host.
    selectedHarnessRefetchGateRef.current =
      selectedHarnessRefetchGate && !asksAccess;
    presenceRef.current = presence;
  });
  // Shared by both intent effects below - a stable identity (empty deps) so
  // listing it as an effect dependency never itself retriggers them.
  //
  // Each query is asked separately whether it is due, rather than sharing one
  // verdict: models are seeded by the app-load prefetch while the commands
  // prewarm is only ever fired from here, so a shared verdict keyed on models
  // would leave a Traycer/OpenRouter/Hugging Face server un-prewarmed for the
  // whole first
  // window (their models come from remote HTTP and never touch it - only
  // `listCommands` does).
  const runSelectedHarnessIntentRefetch = useCallback(() => {
    if (!selectedHarnessRefetchGateRef.current) return;
    // The gate stays open behind the screen, where a chat's saved settings can
    // still move the selection.
    if (!presenceRef.current.isOnScreen()) return;
    refetchModelsWhenDue(selectedModelsQueryRef.current);
    const runFolder = runFolderModelsRef.current;
    if (runFolder.from === "folder") refetchModelsWhenDue(runFolder.query);
    const commands = selectedCommandsQueryRef.current;
    if (
      harnessCatalogEntryNeedsRefresh({
        dataUpdatedAt: commands.dataUpdatedAt,
        isError: commands.isError,
        isFetching: commands.isFetching,
        modelCount: null,
      })
    ) {
      void commands.refetch();
    }
  }, []);
  // Explicit intent edges - with the Fallback test-model panel's, the only
  // thing that RE-fetches an already-warm model catalog outside the app-load
  // fill and the manual refresh button (first loads belong to
  // `selectedModelsQuery` / `activeProviderModelsQuery` below via TanStack's
  // no-data path; every model query is cache-only, see
  // `use-gui-harness-catalog.ts`). They refresh just the selected harness, so
  // opening the picker never fans out across every provider, and only once
  // its cached entry is due (aged past the window, errored, or empty), so an
  // open on a warm non-empty cache costs nothing. That also makes them the
  // intent-driven prewarm for a reaped OpenCode-backed server (the age
  // threshold is the host's idle timeout) and the error-recovery path, now
  // that a failed fetch no longer self-heals on a background timer.
  useEffect(() => {
    if (!visibleOpen) return;
    runSelectedHarnessIntentRefetch();
  }, [runSelectedHarnessIntentRefetch, visibleOpen]);
  const skipInitialSelectionRefetchRef = useRef(true);
  useEffect(() => {
    if (skipInitialSelectionRefetchRef.current) {
      skipInitialSelectionRefetchRef.current = false;
      return;
    }
    runSelectedHarnessIntentRefetch();
  }, [
    asksAccess,
    runSelectedHarnessIntentRefetch,
    selection.harnessId,
    selection.profileId,
  ]);
  const catalogActive = activityEnabled && visibleOpen;
  // `"cached-only"`: the open popover renders every rail entry's models from
  // whatever the run-target host's cache slots hold (the prefetcher's app-load
  // fill on the default host; nothing, at first, on a cold remote one). The
  // fetches are the picker's own and per-harness - `selectedModelsQuery` above
  // for the committed selection, `activeProviderModelsQuery` below for the
  // browsed rail entry - so opening the picker on a cold host spawns at most
  // the one provider the user is looking at, never the whole rail.
  const catalog = useGuiHarnessCatalogForClient(runTargetClient, null, {
    enabled: catalogActive,
    subscribed: catalogActive,
    modelsFetch: "cached-only",
  });
  const cloudTraycer = useCloudTraycerModels(
    sandboxPick.target !== null,
    catalogActive,
  );
  const catalogHarnesses = useMemo(
    () =>
      orderModelPickerHarnesses(
        withCloudTraycerModels(
          listedHarnesses(seams.listsHarness, catalog.harnesses),
          harnesses,
          cloudTraycer,
        ),
        newerSignedInHarnessIds,
      ),
    [
      catalog.harnesses,
      cloudTraycer,
      harnesses,
      newerSignedInHarnessIds,
      seams.listsHarness,
    ],
  );
  const degradedHarnessIds = useMemo(() => {
    const signedOut = degradedHarnessIdsFromProviderStates(
      providersQuery.data?.providers ?? [],
    );
    for (const harness of catalogHarnesses) {
      if (harness.enabled && isHarnessRowSignedOut(harness)) {
        signedOut.add(harness.id);
      }
    }
    return signedOut;
  }, [catalogHarnesses, providersQuery.data]);
  const refreshCatalog = useRefreshHarnessCatalogForClient(runTargetClient);
  const runTargetReadiness = useReactiveHostReadiness(runTargetClient);
  const runTargetReachability = useHostReachability(targetHostId);
  const computerName = computerNameFromLabel(
    runTargetReachability.hostLabel,
    targetHostId,
  );
  const signedOutLocalLabel = `Local sign-in · signed out on ${computerName}`;
  const tooOldNotice = useTooOldToConnectNotice(targetHostId);
  const hostUnavailableLabel = modelPickerHostUnavailableLabel({
    tooOldNotice,
    hostId: runTargetHostId,
    hasRpcEndpoint: runTargetReadiness.hasRpcEndpoint,
    reachability: runTargetReachability,
    sandboxRunTarget: sandboxPick.target,
    hostStarting,
  });
  const handleRefreshCatalog = useCallback(async () => {
    await refreshCatalog();
  }, [refreshCatalog]);
  const selected = selectedModelsState({
    sandboxPick,
    selection,
    runFolderModels,
    hostCatalog: selectedModelsQuery.data,
    hostModelsPending: selectedModelsQuery.isPending,
    hostFetchEnabled: selectedHarnessRefetchGate,
    hostAvailable: selectedHarnessAvailable,
    activityEnabled,
  });
  const selectedModels = selected.models;
  const modelsPending = selected.pending;
  const harnessesPending = harnessesQueryPending(
    readsTarget,
    runTargetClient,
    harnessesQuery.isPending,
  );
  const selectedProviderState = providersQuery.data?.providers.find(
    (provider) =>
      providerIdToGuiHarnessId(provider.providerId) === selection.harnessId,
  );
  const selectedLocalPinLabel = labelForLocalPin({
    profileId: selection.profileId,
    provider: selectedProviderState,
    pinned:
      !defaultsAccount ||
      accountChosen ||
      explicitProfileByHarness[selection.harnessId] === null,
    label: signedOutLocalLabel,
  });
  const selectedProfiles = useMemo(
    () => ({
      selection,
      selectedHarnessProfiles:
        profilesByHarnessId.get(selection.harnessId) ?? [],
      localPinLabel: selectedLocalPinLabel,
      selectedHarnessRemovedProfiles: removedProfilesForHarness(
        removedProfilesByHarnessId,
        selection.harnessId,
      ),
    }),
    [
      profilesByHarnessId,
      removedProfilesByHarnessId,
      selectedLocalPinLabel,
      selection,
    ],
  );
  const { savedLook, heldModelName } = useChipLook(store, selectedProfiles, {
    pack,
    waiting,
    target: targetHostId,
    catalog: selectedModelsQuery.data,
    placeholder: selectedModelsQuery.isPlaceholderData,
    ...accountRead({
      providersQuery,
      runTargetReadiness,
      runTargetReachability,
      targetHostId,
      ownTarget: sandboxPick.target === null,
      activityEnabled,
      readsTarget,
      available: hostUnavailableLabel === null,
    }),
    catalogAt: selectedModelsQuery.dataUpdatedAt,
  });
  const ultracodeControls = useUltracodePickerControls(
    store,
    withUltracode,
    selection,
    { selected: selectedModel, listed: selected.listed, saved: savedLook },
  );
  const presentation = useMemo(
    () =>
      deriveHarnessModelPickerPresentation({
        ...selectedProfiles,
        models: selectedModels,
        selectedModel,
        listedModel: selected.listed,
        heldModelName,
        savedLook,
        reasoningFooter,
        serviceTierFooter,
        maxModeContext,
        harnessesPending,
        modelsPending,
        selectedHarnessAvailable: selected.available,
      }),
    [
      harnessesPending,
      modelsPending,
      reasoningFooter,
      savedLook,
      selected.available,
      selectedModels,
      selectedModel,
      selected.listed,
      selectedProfiles,
      serviceTierFooter,
      heldModelName,
      maxModeContext,
    ],
  );
  const trimmedQuery = query.trim();
  const hasQuery = trimmedQuery.length > 0;

  const resolvedActiveProviderId = useMemo(
    () =>
      resolveActiveProviderId({
        harnesses: catalogHarnesses,
        activeProviderId,
        selectedProviderId: selection.harnessId,
        degradedHarnessIds,
        preparingByHarnessId,
        profilesByHarnessId,
      }),
    [
      activeProviderId,
      catalogHarnesses,
      degradedHarnessIds,
      preparingByHarnessId,
      profilesByHarnessId,
      selection.harnessId,
    ],
  );
  // Mirrors Settings' `providerCanStartProfileOauth` gate: OAuth sign-in
  // needs a local host that advertises login args for the browsed provider,
  // has it turned on and has a CLI to run for it.
  // A tab-bound composer gates on the TAB's host locality (`createProfileHostIsLocal`,
  // resolved from `createProfileHostId`), never the renderer-default host.
  const createProfileGate = resolvePickerCreateProfileGate(
    hostStarting,
    createProfileHostIsLocal,
    createProfileStateByHarnessId.get(resolvedActiveProviderId),
  );
  const defaultProfiles = useOtherComposerProfiles(
    profileHostId,
    selection.harnessId,
    {
      list: providersQuery.data,
      evidence: {
        harnesses: harnessesQuery.data?.harnesses,
        catalogUpdatedAt: harnessesQuery.dataUpdatedAt,
        providerUpdatedAt: providersQuery.dataUpdatedAt,
      },
    },
    defaultsAccount,
  );
  const rememberedProfiles = useComposerHarnessMemoryStore(
    useShallow((state) => selectLastProfileByHarness(state, profileHostId)),
  );
  // The dot, provider switch and model list must agree on the target computer’s account.
  // An explicit null is a Terminal pin, distinct from a provider not yet visited.
  const { activeProfileIdByHarnessId, activePanelProfileId } = useMemo(() => {
    const map = new Map<GuiHarnessId, string | null>();
    const defaultTraycerId =
      traycerAccounts?.kind === "listed" ? traycerAccounts.defaultId : null;
    const defaultProfileOf = (harnessId: GuiHarnessId): string | null =>
      harnessId === "traycer"
        ? defaultTraycerId
        : (defaultProfiles?.[harnessId] ?? null);
    const rememberedProfileOf = (harnessId: GuiHarnessId): string | null =>
      harnessId === "traycer"
        ? defaultTraycerId
        : (rememberedProfiles[harnessId] ?? null);
    for (const [harnessId, profiles] of profilesByHarnessId) {
      map.set(
        harnessId,
        defaultsAccount && harnessId !== selection.harnessId
          ? defaultProfileOf(harnessId)
          : resolveActiveProfileForHarness({
              harnessId,
              profiles,
              rememberedProfileId: rememberedProfileOf(harnessId),
              ambientSignedOut: degradedHarnessIds.has(harnessId),
              browsedProfileId: browsedProfiles.get(harnessId),
              selectedProfileId:
                harnessId === selection.harnessId
                  ? selection.profileId
                  : undefined,
            }),
      );
    }
    if (!map.has(selection.harnessId))
      map.set(selection.harnessId, selection.profileId);
    return {
      activeProfileIdByHarnessId: map,
      activePanelProfileId: map.get(resolvedActiveProviderId) ?? null,
    };
  }, [
    resolvedActiveProviderId,
    browsedProfiles,
    defaultsAccount,
    defaultProfiles,
    traycerAccounts,
    rememberedProfiles,
    profilesByHarnessId,
    degradedHarnessIds,
    selection.harnessId,
    selection.profileId,
  ]);

  const {
    entry: activeProvider,
    retryModels,
    ambientSignOutAt,
  } = useBrowsedProviderCatalogEntry({
    runTargetClient,
    browsedProviderId: resolvedActiveProviderId,
    browsedProfileId: activePanelProfileId,
    catalogHarnesses,
    catalogActive: useUnlessAsleep(targetHostId, catalogActive),
    cloudTraycer,
  });
  const catalogHarnessesLoading = useUnlessAsleep(
    targetHostId,
    catalog.harnessesLoading,
  );
  const { listUnavailableLabel, refreshDisabledReason } = useModelListNotes({
    open: visibleOpen,
    hostUnavailableLabel,
    target: sandboxPick.target,
    targetHostId,
    harnessesLoading: catalogHarnessesLoading,
    entry: activeProvider,
    cloudTraycer,
  });
  const harnessesFailed = harnessListFailed(
    catalog.harnessesError !== null,
    sandboxPick.target,
  );
  useRefreshProviderListOnAmbientSignOut(
    runTargetReadiness.hostId,
    ambientSignOutAt,
  );
  function openProviderSettings(focusTab: string): void {
    focusProviderSettings(focusTab, false, activePanelProfileId);
  }
  function signInProfile(profileId: string | null): void {
    focusProviderSettings("usage", true, profileId);
  }
  function focusProviderSettings(
    focusTab: string,
    startSignIn: boolean,
    profileId: string | null,
  ): void {
    // Settings has its own host scope. The picker may be following the
    // app-wide default (`runTargetHostId === null`), so hand Settings the
    // concrete host backing this picker rather than the follow-default
    // sentinel; otherwise a remembered Settings scope could win instead.
    const focusHostId = runTargetReadiness.hostId ?? runTargetHostId;
    closeOnly();
    openSettings({
      section: "providers",
      resetToGeneral: false,
      tab: null,
      draft: null,
      hostId: focusHostId,
      provider: {
        harnessId: resolvedActiveProviderId,
        tab: focusTab,
        ...(focusTab === "usage"
          ? { profileId: profileId ?? "ambient", startSignIn }
          : {}),
      },
    });
  }
  function openHostUpdates(): void {
    closeOnly();
    openSettings({
      section: "host",
      resetToGeneral: false,
      tab: "updates",
      draft: null,
      hostId: runTargetClient?.getActiveHostId() ?? runTargetHostId,
    });
  }

  const activePanelLabel = useMemo(
    () =>
      activeProvider?.label ??
      harnesses.find((harness) => harness.id === resolvedActiveProviderId)
        ?.label ??
      "",
    [activeProvider, harnesses, resolvedActiveProviderId],
  );
  // Profiles the active provider's strip renders (provisional/mid-OAuth
  // profiles filtered out) - none means no dropdown and no rail dot.
  const activeProviderProfiles = useMemo(
    () => profilesByHarnessId.get(resolvedActiveProviderId) ?? [],
    [profilesByHarnessId, resolvedActiveProviderId],
  );
  const activeProviderProfileEnablementPending =
    useProviderProfileEnablementPending(
      runTargetClient,
      guiHarnessIdToProviderId(resolvedActiveProviderId),
    );
  // The browsed provider's full CLI state, for the panel's ambient-auth line
  // (which credential a single-profile provider is actually running on - e.g.
  // Copilot riding the GitHub CLI's login). Same `providers.list` response the
  // rail already reads for degraded/profile state - no extra query.
  const activeProviderState = useMemo(
    () =>
      providersQuery.data?.providers.find(
        (provider) =>
          providerIdToGuiHarnessId(provider.providerId) ===
          resolvedActiveProviderId,
      ) ?? null,
    [providersQuery.data, resolvedActiveProviderId],
  );
  const localSignIn = pickerLocalSignIn({
    state: activeProviderState,
    providerLabel: activePanelLabel,
    terminalLoginSurface,
    runTargetHostId: runTargetReadiness.hostId,
    hostUnavailableLabel,
    onClosePicker: closeOnly,
    onSignInInSettings: () => focusProviderSettings("usage", true, null),
  });
  const railEntries = useMemo(
    () =>
      visibleRailEntries({
        harnesses: catalogHarnesses,
        fallbackHarnesses: harnesses,
        degradedHarnessIds,
        preparingByHarnessId,
        profilesByHarnessId,
        removedProfilesByHarnessId,
        activeProfileIdByHarnessId,
      }),
    [
      activeProfileIdByHarnessId,
      catalogHarnesses,
      degradedHarnessIds,
      harnesses,
      preparingByHarnessId,
      profilesByHarnessId,
      removedProfilesByHarnessId,
    ],
  );
  const rows = useMemo(
    () =>
      buildAllHarnessModelRows(
        catalogHarnesses.flatMap((cachedHarness) => {
          const harness =
            activeProvider?.id === cachedHarness.id
              ? activeProvider
              : cachedHarness;
          return harness.available ? [{ harness, models: harness.models }] : [];
        }),
      ),
    [activeProvider, catalogHarnesses],
  );
  const selectedRowId = useMemo(
    () => markedModelRowId(embedding, selection, rows),
    [embedding, rows, selection],
  );
  // The OpenCode model providers the person hid in Settings. Their models
  // leave the list and search, except the row already selected, so a chat on
  // one still shows what it runs on.
  const hiddenModelProviders = useMemo(
    () => new Set(activeProviderState?.hiddenModelProviders ?? []),
    [activeProviderState],
  );
  const allProviderRows = useMemo(
    () =>
      rows.filter(
        (row) =>
          row.harnessId === resolvedActiveProviderId &&
          !isClaudeDefaultModel(row.harnessId, row.value),
      ),
    [resolvedActiveProviderId, rows],
  );
  const providerRows = useMemo(
    () =>
      withoutHiddenModelProviderRows(
        allProviderRows,
        hiddenModelProviders,
        selectedRowId,
      ),
    [allProviderRows, hiddenModelProviders, selectedRowId],
  );
  const providerSearchIndex = useMemo(
    () => createModelRowSearchIndex(providerRows),
    [providerRows],
  );
  const visibleRows = useMemo(() => {
    if (!hasQuery) return providerRows;
    return flattenModelRowSections(
      sectionModelRowsByProviderRank(
        filterModelRows(providerRows, providerSearchIndex, query),
      ),
    );
  }, [hasQuery, providerRows, providerSearchIndex, query]);
  const visibleRowsById = useMemo(
    () => new Map(visibleRows.map((row) => [row.id, row])),
    [visibleRows],
  );
  const { effectiveActiveRowId, initialTopMostItemIndex } = resolveRowAnchors({
    visibleRows,
    visibleRowsById,
    selectedRowId,
    activeRowId,
    hasQuery,
  });
  const activeRow = visibleRowsById.get(effectiveActiveRowId) ?? null;
  const listKey = modelRowsListKey({
    openVersion,
    hasQuery,
    query: trimmedQuery,
    activeProviderId: resolvedActiveProviderId,
  });
  const selectRow = useCallback(
    (row: HarnessModelRow) => {
      if (disabled) {
        closeOnly();
        return;
      }
      // Commit the picked model through the memory-aware funnel (restores that
      // (provider, model)'s remembered effort/tier, or the model's defaults).
      // Selecting a model keeps the picker open; it only closes on an outside
      // click / escape (handled by Popover's onOpenChange -> closeOnly).
      const state = store.getState();
      const profileId = profileForModelCommit(
        state,
        row.harnessId,
        activePanelProfileId,
      );
      if (profileId !== undefined && profileId !== activePanelProfileId) return;
      commitSelection(store, row.harnessId, row.value, profileId);
    },
    [activePanelProfileId, closeOnly, disabled, store],
  );
  const handleRailEntryChange = useCallback(
    (providerId: ProviderId) => {
      const browsedProfileId = browsedProfiles.get(providerId);
      // Only an AVAILABLE, non-degraded entry commits a switch (restoring its
      // remembered model/effort/tier, or landing on an embedding's own
      // model). A degraded / unavailable entry just browses the rail - the
      // panel shows its reauth / setup CTA, no commit.
      const entry = railEntries.find(
        (candidate) => candidate.harness.id === providerId,
      );
      if (entry !== undefined && entry.harness.available && !entry.degraded) {
        const resolvedProfileId =
          activeProfileIdByHarnessId.get(providerId) ?? null;
        // A rail click in a new composer chooses a provider. Only a profile
        // row click chooses its account.
        const profileId = profileForModelCommit(
          store.getState(),
          providerId,
          resolvedProfileId,
        );
        // Revisiting Claude's rail entry must not replace a delegated model
        // with the model remembered from a different chat.
        if (
          providerId !== selection.harnessId ||
          !isClaudeDefaultModel(providerId, selection.modelSlug)
        ) {
          commitSelection(
            store,
            providerId,
            providerSwitchSlug(embedding, providerId),
            profileId,
          );
        }
        setActiveRailEntry(providerId, resolvedProfileId);
        return;
      }
      setActiveRailEntry(providerId, browsedProfileId);
    },
    [
      browsedProfiles,
      activeProfileIdByHarnessId,
      embedding,
      railEntries,
      selection.harnessId,
      selection.modelSlug,
      setActiveRailEntry,
      store,
    ],
  );
  const handleProfileChange = useCallback(
    (providerId: ProviderId, profileId: string | null) => {
      // Same-provider profile changes only replace the credential, preserving
      // the user's configured model, reasoning effort, and tier. The provider
      // can differ after browsing a degraded rail entry without committing it,
      // or when this globally retained create-profile callback resolves after
      // another control changed the selection. In that case preserve the old
      // provider-switch behavior and restore the target provider's remembered
      // settings (an embedding's own model instead) rather than pairing its
      // profile with the current provider.
      if (store.getState().selection.harnessId === providerId) {
        commitProfileSelection(store, profileId);
      } else {
        commitSelection(
          store,
          providerId,
          providerSwitchSlug(embedding, providerId),
          profileId,
        );
        store.getState().onExplicitPick?.({ profileId });
        store.getState().recordAccountPick();
        if (pickMemoryHost(store.getState()) !== null) {
          useComposerHarnessMemoryStore
            .getState()
            .recordExplicitProfilePick(providerId, profileId);
        }
      }
      setActiveRailEntry(providerId, profileId);
    },
    [embedding, setActiveRailEntry, store],
  );

  const handleKeyDown = useCallback(
    (event: KeyboardEvent<HTMLElement>) => {
      handleHarnessModelPickerKeyDown(event, {
        visibleRows,
        effectiveActiveRowId,
        activeRow,
        trimmedQuery,
        listRef,
        onActiveRowId: setActiveRowId,
        onSelectRow: selectRow,
        onQueryChange: handleQueryChange,
        onClose: closeOnly,
      });
    },
    [
      activeRow,
      closeOnly,
      effectiveActiveRowId,
      handleQueryChange,
      selectRow,
      setActiveRowId,
      trimmedQuery,
      visibleRows,
    ],
  );

  const sandboxPicker =
    embedding === null ? use(DraftSandboxPickerContext) : null;
  const controlsHidden = sandboxPicker !== null;
  // Type-to-filter is what a keyboard-driven user opens this for, and the
  // panel is opened often - every harness or model change. On a touch pointer
  // the same focus is a software keyboard over the list the tap was aiming at,
  // so the search stands down and waits to be tapped. Nothing is stranded:
  // the panel stays open with focus where the trigger left it, and closing
  // still returns the composer its caret. The pointer decides, not the
  // viewport and not the build.
  useEffect(() => {
    if (!visibleOpen || coarsePointer || controlsHidden) return;
    const timer = window.setTimeout(() => {
      inputRef.current?.focus();
    }, 0);
    return () => {
      window.clearTimeout(timer);
    };
  }, [coarsePointer, controlsHidden, visibleOpen]);

  // Leader-key scope: while open, ⌘+digit switches the browsed rail entry
  // (suppressing epic-tab switching), ⌥+1–9 sets thinking, and ⌥+0 toggles Fast.
  // `railEntries` mirrors what `ProviderRail` renders so digits line up with
  // the badges. Both handlers are pure state writes, so the search input keeps
  // focus and the user can keep typing after switching.
  // Unavailable settings consume their digits while the picker is open.
  // The footer always reflects the selected model (not the browsed rail), so
  // ⌥+digit sets that model's level even while ⌘ browses a different provider.
  const reasoningActionable = reasoningFooterActionable(reasoningFooter);
  usePickerLeaderScope({
    open: visibleOpen,
    controlsHidden,
    railEntries,
    onEntryChange: handleRailEntryChange,
    reasoning: reasoningFooter,
    reasoningActionable,
    serviceTier: serviceTierFooter,
    activeProviderId: resolvedActiveProviderId,
    activeProviderProfiles,
    activeProviderProfileAdmission: profileAdmission,
    profileEnablementPending: activeProviderProfileEnablementPending,
    onProfileChange: handleProfileChange,
  });

  const modelPickerChord = useShownChord("composer.model-picker.toggle");
  const pickerSurfaceKey = usePickerSurfaceKey();
  const activationController = useMemo(
    () => ({
      toggle: () => handleOpenChange(!visibleOpen),
      getSurfaceKey: () => pickerSurfaceKey,
      openForHarness,
      getSelectionSummary: () =>
        modelPickerSelectionSummary(
          presentation.label,
          presentation.reasoningLabel,
        ),
    }),
    [
      handleOpenChange,
      visibleOpen,
      presentation,
      openForHarness,
      pickerSurfaceKey,
    ],
  );
  // Both shortcuts and the layout hotspot belong to an active composer.
  const modelHotspotInteractive = isModelHotspotInteractive(
    registerActivation,
    activityEnabled,
  );
  useRegisterActiveModelPicker(
    modelHotspotInteractive && !disabled,
    activationController,
  );
  const { ref: modelHotspotRef } = useLayoutRegion({
    regionId: "model",
    instanceId: tileId,
  });
  // Layout ▸ Composer ▸ Reasoning level. Read here rather than in the trigger
  // so the chip stays a pure function of its props.
  const reasoningIndicator = useRegionValue("model", "style");
  const tooltipLabel = (
    <HarnessModelPickerTooltip
      selection={selection}
      selectedHarness={selectedHarness}
      presentation={presentation}
      reasoningIndicator={reasoningIndicator}
      selectedModel={selectedModel}
      serviceTierFooter={serviceTierFooter}
      ultracodeRequested={ultracodeControls.requested}
      profiles={profilesByHarnessId.get(selection.harnessId)}
      removedProfiles={removedProfilesForHarness(
        removedProfilesByHarnessId,
        selection.harnessId,
      )}
      localPinLabel={selectedLocalPinLabel}
      shortcut={modelPickerChord}
    />
  );

  const composerFace = (
    <HarnessModelPickerTriggerTooltip
      pickerOpen={visibleOpen}
      label={tooltipLabel}
    >
      <HarnessModelTrigger
        {...paneActivationDeferProps}
        ref={modelHotspotInteractive ? modelHotspotRef : undefined}
        selection={selection}
        label={presentation.label}
        reasoningLabel={presentation.reasoningLabel}
        reasoningStep={presentation.reasoningStep}
        reasoningIndicator={reasoningIndicator}
        serviceTierLabel={presentation.activeServiceTierLabel}
        serviceTierActive={presentation.serviceTierActive}
        ultracode={ultracodeControls.chip}
        maxModeRequired={presentation.maxModeRequired}
        profileLabel={presentation.profileLabel}
        profileAccentDot={presentation.profileAccentDot}
        lastSignIn={previousSignIn(visibleOpen, savedLook)}
        packStatus={chipPackStatus(pack, waiting)}
        isLoading={presentation.isLoading}
        disabled={disabled}
        labelDisplay={props.labelDisplay}
      />
    </HarnessModelPickerTriggerTooltip>
  );

  return (
    <PickerPopover open={visibleOpen} onOpenChange={handleOpenChange}>
      <PickerPopoverTrigger asChild>
        {pickerFace(embedding, composerFace)}
      </PickerPopoverTrigger>
      <HarnessModelPickerPanel
        align="end"
        sandboxPicker={sandboxPicker}
        trimmedQuery={trimmedQuery}
        hasQuery={hasQuery}
        listboxId={listboxId}
        idPrefix={idPrefix}
        inputRef={inputRef}
        query={query}
        onQueryChange={handleQueryChange}
        activeProviderLabel={activePanelLabel}
        activeDescendant={modelRowActiveDescendant(idPrefix, activeRow)}
        onKeyDown={handleKeyDown}
        catalogHarnesses={catalogHarnesses}
        fallbackHarnesses={harnesses}
        profilesByHarnessId={profilesByHarnessId}
        removedProfilesByHarnessId={removedProfilesByHarnessId}
        resolvedActiveProviderId={resolvedActiveProviderId}
        activeProfileId={activePanelProfileId}
        activeProfileIdByHarnessId={activeProfileIdByHarnessId}
        activeProviderProfiles={activeProviderProfiles}
        profileEnablementPending={activeProviderProfileEnablementPending}
        activeProviderState={activeProviderState}
        runTargetComputerName={computerName}
        localPinLabel={
          resolvedActiveProviderId === selection.harnessId
            ? selectedLocalPinLabel
            : labelForLocalPin({
                profileId: activePanelProfileId,
                provider: activeProviderState,
                pinned:
                  explicitProfileByHarness[resolvedActiveProviderId] === null,
                label: signedOutLocalLabel,
              })
        }
        degradedHarnessIds={degradedHarnessIds}
        preparingByHarnessId={preparingByHarnessId}
        onRetryPack={handleRetryPack}
        catalogHarnessesLoading={catalogHarnessesLoading}
        onEntryChange={handleRailEntryChange}
        onProfileChange={handleProfileChange}
        onRefreshCatalog={handleRefreshCatalog}
        hostUnavailableLabel={listUnavailableLabel}
        refreshDisabledReason={refreshDisabledReason}
        onOpenProviderSettings={openProviderSettings}
        onOpenHostUpdates={openHostUpdates}
        onClosePicker={closeOnly}
        onSignInProfile={signInProfile}
        localSignIn={localSignIn}
        onRetryModels={retryModelsWhenReady(hostStarting, retryModels)}
        listRef={listRef}
        listKey={listKey}
        visibleRows={visibleRows}
        hiddenModelProviders={hiddenModelProviders}
        selectedRowId={selectedRowId}
        effectiveActiveRowId={effectiveActiveRowId}
        hoveredRowId={hoveredRowId}
        initialTopMostItemIndex={initialTopMostItemIndex}
        catalogHarnessesError={harnessesFailed}
        activeProvider={activeProvider}
        onHoverRow={setHoveredRowId}
        onActiveRow={setActiveRowId}
        onSelectRow={selectRow}
        reasoningFooter={reasoningFooter}
        ultracodeFooter={ultracodeControls.footer}
        reasoningPickerOpen={visibleOpen}
        serviceTierFooter={serviceTierFooter}
        maxModeContextKind={maxModeRowContextKind(maxModeContext)}
        maxModeRequired={presentation.maxModeListed}
        createProfileHostId={createProfileHostId}
        runTargetHostId={runTargetHostId}
        terminalLoginSurface={terminalLoginSurface}
        createProfileDisabled={createProfileGate.disabled}
        createProfileDisabledReason={createProfileGate.reason}
        profileAdmission={profileAdmission}
        closeFocusesComposer={embedding === null}
        footer={seams.footer}
      />
    </PickerPopover>
  );
}

/**
 * The embedding's optional seams, each `null` for a composer. Read in one
 * place so the component body carries one branch for them, not two.
 */
function embeddingSeams(embedding: HarnessModelPickerEmbedding | null): {
  readonly onOpenChange: ((open: boolean) => void) | null;
  readonly footer: ReactNode | null;
  readonly listsHarness: ((harness: HarnessOption) => boolean) | null;
} {
  if (embedding === null) {
    return { onOpenChange: null, footer: null, listsHarness: null };
  }
  return {
    onOpenChange: embedding.onOpenChange,
    footer: embedding.footer,
    listsHarness: embedding.listsHarness,
  };
}

/** The rows `HarnessModelPickerEmbedding.listsHarness` keeps. */
function listedHarnesses<T extends HarnessOption>(
  listsHarness: ((harness: HarnessOption) => boolean) | null,
  harnesses: ReadonlyArray<T>,
): ReadonlyArray<T> {
  return listsHarness === null ? harnesses : harnesses.filter(listsHarness);
}

/**
 * The popover's trigger: the composer's chip in its summary tooltip, or an
 * embedding's own face with no tooltip around it.
 */
function pickerFace(
  embedding: HarnessModelPickerEmbedding | null,
  composerFace: ReactElement,
): ReactElement {
  return embedding === null ? composerFace : embedding.trigger;
}

/**
 * The account a model or provider click commits. On the selected provider it
 * is the committed account as the store holds it at the click, never one the
 * picker browsed when it opened: the list may have moved the committed one
 * since.
 */
function profileForModelCommit(
  state: ComposerToolbarStoreState,
  harnessId: ProviderId,
  browsedProfileId: string | null,
): string | null | undefined {
  if (harnessId === state.selection.harnessId) return state.selection.profileId;
  return state.catalog.defaultsSignedOutAccount ? undefined : browsedProfileId;
}

/**
 * The model a provider switch commits. `null` is `commitSelection`'s
 * provider-switch lever - the provider's remembered model from composer memory
 * - which only a composer wants; an embedding names its own.
 */
function providerSwitchSlug(
  embedding: HarnessModelPickerEmbedding | null,
  providerId: ProviderId,
): string | null {
  return embedding === null ? null : embedding.providerSwitchModel(providerId);
}

/**
 * The row the list checks as chosen. `""` is `selectedModelRowId`'s own "no
 * row" answer, which an embedding asks for until it has a selection to mark.
 */
function markedModelRowId(
  embedding: HarnessModelPickerEmbedding | null,
  selection: HarnessModelSelection,
  rows: ReadonlyArray<HarnessModelRow>,
): string {
  if (embedding !== null && !embedding.selectionMarked) return "";
  return selectedModelRowId(selection, rows);
}

/** Opens a harness rail without committing a different composer selection. */
function useOpenHarnessModels(
  openRef: RefObject<OpenForHarness | null> | undefined,
  handleOpenChange: (open: boolean) => void,
  setActiveRailEntry: (
    providerId: ProviderId,
    profileId: string | null | undefined,
  ) => void,
): OpenForHarness {
  const open = useCallback(
    (harnessId: GuiHarnessId): void => {
      handleOpenChange(true);
      setActiveRailEntry(harnessId, undefined);
    },
    [handleOpenChange, setActiveRailEntry],
  );
  useImperativeHandle(openRef ?? null, () => open, [open]);
  return open;
}

/**
 * Fills an embedding's `openRef` with the same open a trigger click performs,
 * and clears it on unmount (React's imperative-handle contract). A composer
 * has no ref to fill.
 */
function useEmbeddingOpenHandle(
  embedding: HarnessModelPickerEmbedding | null,
  handleOpenChange: (next: boolean) => void,
): void {
  useImperativeHandle(
    embedding === null ? null : embedding.openRef,
    () => () => {
      handleOpenChange(true);
    },
    [handleOpenChange],
  );
}

function useEmbeddingCloseHandle(
  embedding: HarnessModelPickerEmbedding | null,
  closeOnly: () => void,
): void {
  useImperativeHandle(
    embedding === null ? null : embedding.closeRef,
    () => closeOnly,
    [closeOnly],
  );
}

/**
 * Fills an embedding's `followSelectionRef` with the rail move its doc
 * describes. The selection is read from the store when called, not from this
 * render, so a caller that runs after the store moved - the routing chooser's
 * layout effect - gets the selection it just saw.
 */
function useEmbeddingFollowSelectionHandle(
  embedding: HarnessModelPickerEmbedding | null,
  store: ComposerToolbarStore,
  setActiveRailEntry: (
    providerId: ProviderId,
    profileId: string | null,
  ) => void,
): void {
  useImperativeHandle(
    embedding === null ? null : embedding.followSelectionRef,
    () => () => {
      const { selection } = store.getState();
      setActiveRailEntry(selection.harnessId, selection.profileId);
    },
    [setActiveRailEntry, store],
  );
}

/**
 * Reports the VISIBLE open state to an embedding on every change - see
 * `HarnessModelPickerEmbedding.onOpenChange`. Read off `visibleOpen` rather
 * than hooked into each writer, because the writers are many (the popover,
 * the reducer's direct closes, a disabled surface) and a missed close would
 * leave a hold taken on open with nobody to give it back. The ref starts at
 * `false`, the reducer's initial state, so mounting closed says nothing.
 *
 * Unmounting while visibly open is a close too - the popover goes with the
 * picker - so it is reported once, through the latest callback, exactly as
 * any other close is. An embedding that also cleans up on its own unmount
 * must make the two idempotent (the routing chooser pays its hold once).
 */
function useReportedOpenState(
  visibleOpen: boolean,
  onOpenChange: ((open: boolean) => void) | null,
): void {
  const reportedRef = useRef(false);
  const onOpenChangeRef = useRef(onOpenChange);
  useEffect(() => {
    onOpenChangeRef.current = onOpenChange;
  });
  useEffect(() => {
    if (onOpenChange === null) return;
    if (reportedRef.current === visibleOpen) return;
    reportedRef.current = visibleOpen;
    onOpenChange(visibleOpen);
  }, [onOpenChange, visibleOpen]);
  useEffect(
    () => () => {
      if (!reportedRef.current) return;
      reportedRef.current = false;
      onOpenChangeRef.current?.(false);
    },
    [],
  );
}

/**
 * A model that reports no thinking levels at all, which greys the footer's
 * control rather than removing it. A model that has not RESOLVED yet reports
 * nothing either, and must not read as a model without levels.
 */
function hasNoReasoningLevels(
  selectedModel: ModelOption | null,
  options: ReadonlyArray<ReasoningLevelOption>,
): boolean {
  return selectedModel !== null && options.length === 0;
}

function HarnessModelPickerSurface(props: HarnessModelPickerProps) {
  const askedApart = use(ListsAskedApartContext);
  if (props.presentation) return <PresentationHarnessModelPicker {...props} />;
  return (
    <>
      <HarnessModelPickerImpl {...props} />
      {askedApart ? <HarnessModelPickerListReads {...props} /> : null}
    </>
  );
}

/**
 * Asks for the lists a closed picker shows, for one that only follows them
 * (`useListActivity`); what an open one browses it asks for itself. After the
 * picker, for the reason `ChatComposerListReads` stands after its box.
 */
function HarnessModelPickerListReads(props: HarnessModelPickerProps) {
  const { store, runTargetHostId } = props;
  const activityEnabled = useSurfaceActivity();
  const visible = usePaneVisible();
  const active = useDeferredStart(activityEnabled && visible);
  const lists = { enabled: active, subscribed: active };
  const runTargetClient = useHostClientForHostId(runTargetHostId);
  const selection = useStore(store, (s) => s.selection);
  const sandboxPick = useSandboxTraycerPick(store, selection.harnessId);
  const harnesses = useGuiHarnessesQueryForClient(runTargetClient, lists);
  useProvidersListForClient(runTargetClient, lists);
  useProvidersListForClient(
    useHostClientForHostId(props.createProfileHostId),
    lists,
  );
  const listsHarness = embeddingSeams(props.embedding).listsHarness;
  const selected = harnesses.data?.harnesses.find(
    (harness) => harness.id === selection.harnessId,
  );
  const selectedAvailable =
    selected?.available === true &&
    (listsHarness === null || listsHarness(selected));
  const readsTarget = useUnlessAsleep(
    useRequesterHostId(runTargetClient) ??
      runTargetHostId ??
      UNKNOWN_HOST_PLACEHOLDER,
    active,
  );
  useGuiHarnessModelsQueryForClient(
    runTargetClient,
    selection.harnessId,
    null,
    {
      profileId: selection.profileId,
      enabled:
        readsTarget &&
        hostAnswersSelectedHarness(selectedAvailable, sandboxPick),
      subscribed: active,
    },
  );
  return null;
}
export const HarnessModelPicker = memo(HarnessModelPickerSurface);

/** The same trigger, with no catalog queries, activation registration or writes. */
function PresentationHarnessModelPicker(props: HarnessModelPickerProps) {
  const selection = useStore(props.store, (state) => state.selection);
  const tileId = useComposerTileId();
  const { ref } = useLayoutRegion({
    regionId: "model",
    instanceId: tileId,
  });
  const reasoningIndicator = useRegionValue("model", "style");
  return (
    <HarnessModelTrigger
      ultracode={null}
      ref={ref}
      selection={selection}
      label="Sample model"
      reasoningLabel="Medium"
      reasoningStep={{ index: 1, count: 3 }}
      reasoningIndicator={reasoningIndicator}
      serviceTierLabel={null}
      serviceTierActive={false}
      maxModeRequired={false}
      profileLabel={null}
      profileAccentDot={null}
      isLoading={false}
      disabled={false}
      labelDisplay={props.labelDisplay}
    />
  );
}

function HarnessModelPickerTooltip({
  selection,
  selectedHarness,
  presentation,
  reasoningIndicator,
  selectedModel,
  serviceTierFooter,
  ultracodeRequested,
  profiles,
  removedProfiles,
  localPinLabel,
  shortcut,
}: {
  readonly selection: HarnessModelSelection;
  readonly selectedHarness: HarnessOption | undefined;
  readonly presentation: HarnessModelPickerPresentation;
  readonly reasoningIndicator: ModelStyle;
  readonly selectedModel: ModelOption | null;
  readonly serviceTierFooter: ServiceTierFooterConfig | null;
  readonly ultracodeRequested: boolean;
  readonly profiles: ReadonlyArray<ProviderProfile> | undefined;
  readonly removedProfiles: readonly RemovedProviderProfile[];
  readonly localPinLabel: string | null;
  readonly shortcut: ChordString | null;
}): ReactNode {
  const reasoningLabel = reasoningTooltipLabel(
    reasoningIndicator,
    presentation.reasoningLabel,
    presentation.reasoningStep,
  );
  const tier = serviceTierTooltip(serviceTierFooter, selectedModel);
  const maxLabel = maxModeLabel(presentation.maxModeRequired);
  const profileLabel =
    localPinLabel ??
    profileTooltipLabel(
      selection.harnessId,
      profiles,
      removedProfiles,
      selection.profileId,
    );
  const shortcutLabel =
    shortcut === null ? null : formatChordForDisplay(shortcut);
  return (
    <div className="flex min-w-0 flex-col gap-1 text-left">
      <div className="truncate font-medium">{presentation.label}</div>
      <TooltipSummaryRow
        label="Harness"
        value={selectedHarness?.label ?? selection.harnessId}
      />
      {reasoningLabel === null ? null : (
        <TooltipSummaryRow label="Effort" value={reasoningLabel} />
      )}
      {tier === null ? null : (
        <TooltipSummaryRow label={tier.label} value={tier.value} />
      )}
      {maxLabel === null ? null : (
        <div className="flex min-w-0 flex-col gap-0.5">
          <span className="text-background/70">Max Mode</span>
          <p className="whitespace-normal font-medium">{maxLabel}</p>
        </div>
      )}
      {ultracodeRequested ? <span>Ultracode requested</span> : null}
      {profileLabel === null ? null : (
        <TooltipSummaryRow
          label={selection.harnessId === "traycer" ? "Paid by" : "Profile"}
          value={profileLabel}
        />
      )}
      {shortcutLabel === null ? null : (
        <ShortcutHint>
          <div className="mt-0.5 flex min-w-0 items-center justify-between gap-3 border-t border-background/15 pt-1">
            <span className="text-background/70">Shortcut</span>
            <Kbd className="text-code-xs">{shortcutLabel}</Kbd>
          </div>
        </ShortcutHint>
      )}
    </div>
  );
}

function TooltipSummaryRow({
  label,
  value,
}: {
  readonly label: string;
  readonly value: string;
}): ReactNode {
  return (
    <div className="flex min-w-0 items-center justify-between gap-3">
      <span className="shrink-0 text-background/70">{label}</span>
      <span className="min-w-0 truncate font-medium">{value}</span>
    </div>
  );
}

/**
 * The Effort row while the chip shows the bars glyph: the level's name with
 * the position the bars stand for, so the tooltip spells out what the glyph
 * only draws. The `text` mode keeps the bare name - the chip already says it.
 */
function reasoningTooltipLabel(
  reasoningIndicator: ModelStyle,
  reasoningLabel: string | null,
  reasoningStep: ReasoningStep | null,
): string | null {
  if (
    reasoningIndicator === "text" ||
    reasoningLabel === null ||
    reasoningStep === null
  ) {
    return reasoningLabel;
  }
  const position = formatReasoningPosition(reasoningStep);
  return position === null ? reasoningLabel : `${reasoningLabel} (${position})`;
}

function serviceTierTooltip(
  serviceTierFooter: ServiceTierFooterConfig | null,
  selectedModel: ModelOption | null,
): { readonly label: string; readonly value: string } | null {
  if (serviceTierFooter === null) return null;
  const control = serviceTierControlForModel(selectedModel);
  if (control === "none") return null;
  const selected = selectedServiceTierOption(
    serviceTierFooter.value,
    selectedModel,
  );
  if (control === "menu") {
    return {
      label: "Speed",
      value: selected?.label ?? standardServiceTierLabel(selectedModel),
    };
  }
  const upgrade = selectableServiceTiersForModel(selectedModel)[0];
  return {
    label: "Fast",
    value: `${upgrade.label} ${selected === null ? "off" : "on"}`,
  };
}

function labelForLocalPin(input: {
  readonly profileId: string | null;
  readonly provider:
    | ProvidersListResponse["providers"][number]
    | null
    | undefined;
  readonly pinned: boolean;
  readonly label: string;
}): string | null {
  if (input.profileId !== null) return null;
  const { provider } = input;
  if (
    provider?.localSignIn?.status === "disabled" &&
    provider.profiles.length > 0
  )
    return "Choose an account";
  return input.pinned && provider?.localSignIn?.status === "signed-out"
    ? input.label
    : null;
}

function profileTooltipLabel(
  harnessId: GuiHarnessId,
  profiles: ReadonlyArray<ProviderProfile> | undefined,
  removedProfiles: readonly RemovedProviderProfile[],
  selectedProfileId: string | null,
): string | null {
  if (
    !profileDropdownShown(
      guiHarnessIdToProviderId(harnessId),
      profiles,
      removedProfiles,
      selectedProfileId,
    )
  )
    return null;
  const pin = resolvePickerProfilePin(
    profiles ?? [],
    removedProfiles,
    selectedProfileId,
    null,
  );
  if (pin.kind === "row") return profileDisplayLabel(pin.profile);
  return unlistedProfilePinText(pin.kind);
}

// Short current-selection summary for the palette's "Change model…" subtitle.
// Null while the model label is still resolving so the row shows no stale copy.
function modelPickerSelectionSummary(
  label: string,
  reasoningLabel: string | null,
): string | null {
  if (label.length === 0) return null;
  if (reasoningLabel === null) return label;
  return `${label} · Thinking ${reasoningLabel}`;
}

/**
 * The browsed rail provider's catalog entry, with its models fetched on the
 * picker's own gate now that the catalog fan-out is `"cached-only"`: browsing
 * a rail entry is the intent edge that loads - and, for an OpenCode-backed
 * provider on a cold host, spawns - exactly that provider. Committing a
 * selection points `selectedModelsQuery` at the same cache key, so the common
 * browse==selection case dedupes into one fetch; a degraded-but-available
 * entry (browsable without committing) is covered by THIS query alone.
 * Unavailable entries stay unfetched (mirroring `selectedHarnessRefetchGate`:
 * their panel shows a CTA instead of rows), and a warm slot is never
 * re-pulled (`staleTime: Infinity`).
 *
 * `modelsLoading` is overridden from this hook's own query rather than read
 * off the catalog entry: the catalog's flag mirrors the shared slot's fetch
 * state, which only turns on once the query here actually dispatches - one
 * painted frame after a cold browse. This observer knows it is ABOUT to fetch
 * (`isPending` behind the gate covers that optimistic pre-dispatch render),
 * so the panel's spinner shows from the first frame instead of flashing "No
 * models available".
 *
 * The models are the browsed PROFILE's: the catalog entry holds the ambient
 * account's list (the fan-out and the prefetch fill that slot), and a managed
 * profile can advertise a different one - Codex offers a speed tier per plan.
 * So a managed profile's rows and footer come from this hook's own query on
 * that profile's slot, which the entry's ambient list never stands in for.
 *
 * `retryModels` fetches that slot again, behind the same gate; `null` while
 * the gate is shut.
 */
function useBrowsedProviderCatalogEntry(input: {
  readonly runTargetClient: HostClient<HostRpcRegistry> | null;
  readonly browsedProviderId: ProviderId;
  readonly browsedProfileId: string | null;
  readonly catalogHarnesses: ReadonlyArray<GuiHarnessCatalogEntry>;
  readonly catalogActive: boolean;
  /** Traycer's cloud rows, which no host is asked for; `null` off a sandbox. */
  readonly cloudTraycer: CloudTraycerModels | null;
}): {
  readonly entry: GuiHarnessCatalogEntry | null;
  readonly retryModels: (() => void) | null;
  readonly ambientSignOutAt: number;
} {
  const entry =
    input.catalogHarnesses.find(
      (harness) => harness.id === input.browsedProviderId,
    ) ?? null;
  const hostListsModels =
    input.cloudTraycer === null || input.browsedProviderId !== "traycer";
  // A pending entry promoted by cached models needs no fetch. A known-positive
  // host verdict with no models still needs this targeted cold-cache load.
  const fetchGate =
    input.catalogActive &&
    hostListsModels &&
    entry?.available === true &&
    (input.browsedProfileId !== null ||
      !entry.availabilityPending ||
      entry.models.length === 0);
  const modelsQuery = useGuiHarnessModelsQueryForClient(
    input.runTargetClient,
    input.browsedProviderId,
    null,
    {
      enabled: fetchGate,
      subscribed: input.catalogActive,
      profileId: input.browsedProfileId,
    },
  );
  const modelsLoading = fetchGate && modelsQuery.isPending;
  const ambientProviderId =
    hostListsModels && input.browsedProfileId === null
      ? guiHarnessIdToProviderId(input.browsedProviderId)
      : null;
  const ambientSignOutAt =
    input.catalogActive &&
    ambientProviderId !== null &&
    isProviderSignedOutCatalogError(ambientProviderId, modelsQuery.error)
      ? modelsQuery.errorUpdatedAt
      : 0;
  const refetchModels = modelsQuery.refetch;
  const retryModels = useMemo(
    () =>
      fetchGate
        ? () => {
            void refetchModels();
          }
        : null,
    [fetchGate, refetchModels],
  );
  const browsedEntry = useMemo(() => {
    if (entry === null) return null;
    return hostListsModels
      ? {
          ...entry,
          models:
            modelsQuery.data?.models ??
            (input.browsedProfileId === null ? entry.models : []),
          modelsLoading,
          modelsError:
            modelsQuery.error ??
            (input.browsedProfileId === null ? entry.modelsError : null),
        }
      : entry;
  }, [
    entry,
    hostListsModels,
    input.browsedProfileId,
    modelsLoading,
    modelsQuery.data?.models,
    modelsQuery.error,
  ]);
  return { entry: browsedEntry, retryModels, ambientSignOutAt };
}

// The catalog can discover sign-out while providers.list is still cached.
// The host owns the coverage verdict, so ask it once for this failure even
// if the refetch fails or leaves the catalog's error in place.
function useRefreshProviderListOnAmbientSignOut(
  hostId: string | null,
  signedOutAt: number,
): void {
  const queryClient = use(QueryClientContext);
  const refreshedThroughByHost = useRef(new Map<string, number>());
  useEffect(() => {
    if (hostId === null || queryClient === undefined) return;
    const refreshedThrough = refreshedThroughByHost.current.get(hostId) ?? 0;
    if (signedOutAt > refreshedThrough) {
      refreshedThroughByHost.current.set(hostId, signedOutAt);
      const target = { queryKey: providersListQueryKey(hostId), exact: true };
      // Refetch alone joins an in-flight first read. Cancel that snapshot
      // before invalidating the captured host's list.
      void queryClient
        .cancelQueries(target)
        .then(() =>
          queryClient.invalidateQueries(target, { cancelRefetch: false }),
        );
    }
  }, [hostId, queryClient, signedOutAt]);
}

/**
 * Same rule as `modelsPending` inside the picker, for the harness list: with
 * no run-target client (a tab host the directory hasn't resolved, or one this
 * client cannot dial) the query is disabled, not loading - and a disabled
 * query with no cached data reports `isPending` forever, so the trigger would
 * spin for a fetch that will never start.
 */
function harnessesQueryPending(
  activityEnabled: boolean,
  runTargetClient: HostClient<HostRpcRegistry> | null,
  isPending: boolean,
): boolean {
  return activityEnabled && runTargetClient !== null && isPending;
}

type SandboxRunTarget = ComposerToolbarStoreState["sandboxRunTarget"];

/** Where this composer's send runs, and its Traycer models if it is a sandbox. */
interface SandboxTraycerPick {
  readonly target: SandboxRunTarget;
  /**
   * The cloud catalog's models, as the store reads them, for a Traycer pick
   * sent to a sandbox; `null` for any other pick, which its host answers.
   */
  readonly models: ReadonlyArray<ModelOption> | null;
  readonly modelsLoaded: boolean;
}

/**
 * A Traycer pick sent to a sandbox is answered by the cloud catalog, which
 * the store already reads: the run-target host's own list says nothing about
 * it, and a resting sandbox answers nothing at all.
 */
function useSandboxTraycerPick(
  store: ComposerToolbarStore,
  harnessId: ProviderId,
): SandboxTraycerPick {
  const target = useStore(store, (s) => s.sandboxRunTarget);
  const models = useStore(store, (s) => s.catalog.models);
  const modelsLoaded = useStore(store, (s) => s.catalog.modelsLoaded);
  const fromCloud = harnessId === "traycer" && target !== null;
  return { target, models: fromCloud ? models : null, modelsLoaded };
}

/** Whether the run-target host is the one to ask for the selected models. */
function hostAnswersSelectedHarness(
  hostAvailable: boolean,
  sandboxPick: SandboxTraycerPick,
): boolean {
  return hostAvailable && sandboxPick.models === null;
}

/**
 * Which list names what the pick runs: the account's, the run folder's own for
 * Claude's `default`, or none.
 */
type RunFolderModels =
  | { readonly from: "account" | "none" }
  | {
      readonly from: "folder";
      readonly query: SingleHostQueryResult<ListGuiAgentModelsResponse>;
    };

/**
 * Claude's `default` is what the project it runs in makes it
 * (`ANTHROPIC_DEFAULT_MODEL` in its settings), so its name is read in that
 * folder. A surface that cannot tell the folder, or a staged sandbox with an
 * account of its own, has no list to name it from.
 */
function useRunFolderModels(input: {
  readonly client: HostClient<HostRpcRegistry> | null;
  readonly selection: HarnessModelSelection;
  readonly staged: boolean;
  readonly enabled: boolean;
  readonly subscribed: boolean;
}): RunFolderModels {
  const { selection } = input;
  const isDefault = isClaudeDefaultModel(
    selection.harnessId,
    selection.modelSlug,
  );
  const runFolder = use(RunFolderContext);
  const folder = isDefault && !input.staged ? (runFolder ?? null) : null;
  const query = useGuiHarnessModelsQueryForClient(
    input.client,
    selection.harnessId,
    folder,
    {
      profileId: selection.profileId,
      enabled: useListActivity(input.enabled && folder !== null).enabled,
      subscribed: input.subscribed && folder !== null,
    },
  );
  if (!isDefault) return { from: "account" };
  if (input.staged || runFolder === undefined) return { from: "none" };
  return folder === null ? { from: "account" } : { from: "folder", query };
}

function runFolderModelsFrom(
  runFolder: RunFolderModels,
  account: ReadonlyArray<ModelOption>,
): ReadonlyArray<ModelOption> {
  switch (runFolder.from) {
    case "account":
      return account;
    case "none":
      return EMPTY_MODELS;
    case "folder":
      return runFolder.query.data?.models ?? EMPTY_MODELS;
  }
}

function refetchModelsWhenDue(
  models: SingleHostQueryResult<ListGuiAgentModelsResponse>,
): void {
  if (
    harnessCatalogEntryNeedsRefresh({
      dataUpdatedAt: models.dataUpdatedAt,
      isError: models.isError,
      isFetching: models.isFetching,
      modelCount: models.data?.models.length ?? null,
    })
  ) {
    void models.refetch();
  }
}

/** The selected harness's models, from the cloud for a sandbox's Traycer pick. */
function selectedModelsState(input: {
  readonly sandboxPick: SandboxTraycerPick;
  readonly selection: HarnessModelSelection;
  readonly runFolderModels: RunFolderModels;
  readonly hostCatalog:
    | { readonly models: ReadonlyArray<ModelOption> }
    | undefined;
  readonly hostModelsPending: boolean;
  readonly hostFetchEnabled: boolean;
  readonly hostAvailable: boolean;
  readonly activityEnabled: boolean;
}): {
  readonly models: ReadonlyArray<ModelOption>;
  /** The pick's row in the list that answers for where the send runs; `null`
   *  without one. */
  readonly listed: ModelOption | null;
  readonly pending: boolean;
  readonly available: boolean;
} {
  const { sandboxPick, selection, runFolderModels } = input;
  if (sandboxPick.models === null) {
    const models = input.hostCatalog?.models ?? EMPTY_MODELS;
    return {
      models,
      listed: findSelectedModel(
        runFolderModelsFrom(runFolderModels, models),
        selection,
      ),
      // A disabled query without cached data still reports pending, even
      // though it will make no fetch and must not draw a spinner.
      pending: input.hostFetchEnabled && input.hostModelsPending,
      available: input.hostAvailable,
    };
  }
  return {
    models: sandboxPick.models,
    listed: findSelectedModel(sandboxPick.models, selection),
    pending: input.activityEnabled && !sandboxPick.modelsLoaded,
    available: true,
  };
}

/** Traycer's models for a sandbox, from the cloud catalog read. */
interface CloudTraycerModels {
  readonly models: ReadonlyArray<ModelOption>;
  readonly loading: boolean;
  readonly error: CatalogModelsError | null;
}

const EMPTY_CLOUD_MODELS: ReadonlyArray<ModelOption> = [];

/**
 * The cloud catalog's Traycer models while Traycer is answered from there
 * for a sandbox. Read only
 * while the picker's catalog is active.
 */
function useCloudTraycerModels(
  sendsToSandbox: boolean,
  catalogActive: boolean,
): CloudTraycerModels | null {
  const query = useSandboxTraycerModels(catalogActive && sendsToSandbox);
  const { data, error, isPending } = query;
  return useMemo(
    (): CloudTraycerModels | null =>
      sendsToSandbox
        ? {
            models: data ?? EMPTY_CLOUD_MODELS,
            loading: isPending,
            error,
          }
        : null,
    [data, error, isPending, sendsToSandbox],
  );
}

/**
 * Traycer's entry answered by the cloud catalog instead of the picker's host:
 * listed and available whatever that host says of Traycer, with the cloud
 * read's rows, loading and failure. `fallbackHarnesses` names it when the
 * host's catalog does not list Traycer at all.
 */
function withCloudTraycerModels(
  harnesses: ReadonlyArray<GuiHarnessCatalogEntry>,
  fallbackHarnesses: ReadonlyArray<HarnessOption>,
  cloud: CloudTraycerModels | null,
): ReadonlyArray<GuiHarnessCatalogEntry> {
  if (cloud === null) return harnesses;
  const base =
    harnesses.find((harness) => harness.id === "traycer") ??
    fallbackHarnesses.find((harness) => harness.id === "traycer");
  if (base === undefined) return harnesses;
  const entry: GuiHarnessCatalogEntry = {
    ...base,
    enabled: true,
    available: true,
    availabilityPending: false,
    error: null,
    unavailableReason: null,
    models: [...cloud.models],
    modelsLoading: cloud.loading,
    modelsError: cloud.error,
  };
  return [...harnesses.filter((harness) => harness.id !== "traycer"), entry];
}

/**
 * Provider order, and nothing else.
 *
 * Degraded providers used to sink to the bottom here, which is a stable rule
 * only if the verdict behind it is stable - and it is not: `authStatus`
 * arrives with the catalog row while `degradedHarnessIds` comes from a
 * separately-timed `providers.list` query, so either can flip after the list
 * has been drawn. The row the user was reading would then jump to the end of
 * the list under their cursor. Dimming says the same thing without moving
 * anything, so dimming is all that is left.
 */
function orderModelPickerHarnesses<T extends HarnessOption>(
  harnesses: ReadonlyArray<T>,
  newerSignedInHarnessIds: ReadonlySet<GuiHarnessId>,
): ReadonlyArray<T> {
  return sortGuiHarnessesByProviderOrder(
    harnesses.map((harness) =>
      newerSignedInHarnessIds.has(harness.id) && isHarnessRowSignedOut(harness)
        ? { ...harness, authStatus: "authenticated" as const }
        : harness,
    ),
  );
}

function degradedHarnessIdsFromProviderStates(
  providers: ReadonlyArray<ProviderCliState>,
): Set<GuiHarnessId> {
  return new Set(
    providers.flatMap((provider) =>
      providerNeedsPickerReauth(provider)
        ? [providerIdToGuiHarnessId(provider.providerId)]
        : [],
    ),
  );
}

// The definitive "this ambient account cannot run a turn" verdict - the same
// predicate the composer's send gate reads, so the rail's degraded treatment
// and the send gate cannot drift. Since `railHarnessDegraded` applies this set
// regardless of availability, membership must stay limited to the definitive
// signed-out verdict: a missing API key is NOT one (`requiresApiKey` handles
// it under `!available`, and a keyless provider's auth probe reports its own
// definitive `unauthenticated` anyway), and folding it in here would degrade
// live providers on a transient probe state.
function providerNeedsPickerReauth(provider: ProviderCliState): boolean {
  return provider.enabled && isProviderAmbientSignedOut(provider);
}

function removedProfilesByHarnessIdFromList(
  list: ProvidersListResponse,
): ReadonlyMap<GuiHarnessId, readonly RemovedProviderProfile[]> {
  return new Map(
    list.providers.map((provider) => [
      providerIdToGuiHarnessId(provider.providerId),
      removedProfilesForProvider(list, provider.providerId),
    ]),
  );
}

function profilesByHarnessIdFromProviderStates(
  providers: ReadonlyArray<ProviderCliState>,
): ReadonlyMap<GuiHarnessId, ReadonlyArray<ProviderProfile>> {
  return new Map(
    providers.map((provider) => [
      providerIdToGuiHarnessId(provider.providerId),
      provider.profiles,
    ]),
  );
}

/**
 * Traycer's rows are who can pay for its chats, never a login of its own. The
 * account the chat names keeps a row where the computer does not list it, so
 * the chat never reads as another's. That row cannot be picked
 * (`namedAccountRefusal`).
 */
function withTraycerAccounts(
  profiles: ReadonlyMap<GuiHarnessId, ReadonlyArray<ProviderProfile>>,
  input: {
    readonly accounts: TraycerAccounts | undefined;
    readonly selection: HarnessModelSelection;
    readonly teams: readonly EpicShareableTeam[];
  },
): ReadonlyMap<GuiHarnessId, ReadonlyArray<ProviderProfile>> {
  const { accounts, selection, teams } = input;
  if (accounts === undefined) return profiles;
  const listed = accounts.kind === "listed" ? accounts.rows : [];
  const named = namedTraycerAccount(selection);
  const rows =
    named === null ||
    listed.some((row) => row.profileId === selection.profileId)
      ? listed
      : [...listed, traycerAccountRow(named, teams)];
  if (accounts.kind === "older" && rows.length === 0) return profiles;
  const next = new Map(profiles);
  if (rows.length === 0) next.delete("traycer");
  else next.set("traycer", rows);
  return next;
}

function resolveActiveProviderId(input: {
  readonly harnesses: ReadonlyArray<HarnessOption>;
  readonly activeProviderId: ProviderId;
  readonly selectedProviderId: ProviderId;
  readonly degradedHarnessIds: ReadonlySet<GuiHarnessId>;
  readonly preparingByHarnessId: ReadonlyMap<
    GuiHarnessId,
    ProviderPackPreparing
  >;
  readonly profilesByHarnessId: ReadonlyMap<
    GuiHarnessId,
    ReadonlyArray<ProviderProfile>
  >;
}): ProviderId {
  const {
    harnesses,
    activeProviderId,
    selectedProviderId,
    degradedHarnessIds,
    preparingByHarnessId,
    profilesByHarnessId,
  } = input;
  // A provider the user CANNOT RUN is visible but not selectable, so the picker
  // never auto-lands on it - otherwise a first boot would open onto a provider
  // whose model list is empty and whose turn would bounce.
  //
  // "Cannot run" is `providerPackBlocksExecution`, the same question
  // `railEntryPackGated` asks, and NOT "has a pack state at all". Those differ
  // for exactly the case the lazy-download work created: a pack downloading
  // behind a runnable bundled binary. Keep selection in sync with the rail.
  const selectable = (harness: HarnessOption): boolean => {
    const preparing = preparingByHarnessId.get(harness.id);
    if (preparing !== undefined && providerPackBlocksExecution(preparing)) {
      return false;
    }
    return (
      harness.available || railHarnessDegraded(harness, degradedHarnessIds)
    );
  };
  if (
    harnesses.some(
      (harness) => harness.id === activeProviderId && selectable(harness),
    )
  ) {
    return activeProviderId;
  }
  if (
    harnesses.some(
      (harness) => harness.id === selectedProviderId && selectable(harness),
    )
  ) {
    return selectedProviderId;
  }
  // Last resort - neither the active nor the selected provider can be landed
  // on, so prefer a ready provider to showing reauth on a fresh boot.
  // Auth verdicts don't set the sort order, so the first provider
  // might still need sign-in.
  //
  // A degraded provider is still the fallback when every selectable one is
  // degraded: it is browseable and fixable, and the alternative is landing on
  // a provider that is not even selectable.
  const runnable = harnesses.find(
    (harness) =>
      selectable(harness) &&
      !railEntryDegraded(
        harness,
        degradedHarnessIds,
        profilesByHarnessId.get(harness.id) ?? [],
      ),
  );
  return (runnable ?? harnesses.find(selectable))?.id ?? activeProviderId;
}

interface ResolveRowAnchorsInput {
  readonly visibleRows: ReadonlyArray<HarnessModelRow>;
  readonly visibleRowsById: ReadonlyMap<string, HarnessModelRow>;
  readonly selectedRowId: string;
  readonly activeRowId: string;
  readonly hasQuery: boolean;
}

interface ResolveRowAnchorsResult {
  readonly effectiveActiveRowId: string;
  readonly initialTopMostItemIndex: {
    index: number;
    align: "center" | "end" | "start";
    behavior: "auto";
  };
}

function resolveRowAnchors(
  input: ResolveRowAnchorsInput,
): ResolveRowAnchorsResult {
  const { visibleRows, visibleRowsById, selectedRowId, activeRowId, hasQuery } =
    input;
  // While searching, anchor on the top (best) match: scroll to the start and
  // pre-highlight the first result so Enter selects it. `activeRowId` is reset
  // on every keystroke (see `handleQueryChange`), so it only holds a value here
  // when the user has explicitly arrowed through the current result set.
  if (hasQuery) {
    const firstRowId = visibleRows.at(0)?.id ?? "";
    return {
      effectiveActiveRowId: visibleRowsById.has(activeRowId)
        ? activeRowId
        : firstRowId,
      initialTopMostItemIndex: { index: 0, align: "start", behavior: "auto" },
    };
  }
  const selectedRowVisible = visibleRowsById.has(selectedRowId);
  const selectedRowIndex = selectedRowVisible
    ? visibleRows.findIndex((row) => row.id === selectedRowId)
    : -1;
  const fallbackActiveRowId =
    (selectedRowVisible ? selectedRowId : visibleRows.at(0)?.id) ?? "";
  const effectiveActiveRowId = visibleRowsById.has(activeRowId)
    ? activeRowId
    : fallbackActiveRowId;
  return {
    effectiveActiveRowId,
    initialTopMostItemIndex: {
      index: selectedRowIndex === -1 ? 0 : selectedRowIndex,
      align: selectedRowIndex === -1 ? "start" : "center",
      behavior: "auto",
    },
  };
}

function modelRowActiveDescendant(
  idPrefix: string,
  row: HarnessModelRow | null,
): string | undefined {
  if (row === null) return undefined;
  return `${idPrefix}-row-${row.id.replace(/[^a-zA-Z0-9_-]/g, "_")}`;
}

interface ModelRowsListKeyInput {
  readonly openVersion: number;
  readonly hasQuery: boolean;
  readonly query: string;
  readonly activeProviderId: ProviderId;
}

// Note: `selectedRowId` is deliberately NOT part of the key. Selecting a model
// only flips a row's `selected` highlight (prop-driven, no remount) and updates
// the footer. Scroll-to-selected on open is handled by `openVersion` busting the
// key, so baking selection in here would remount the whole Virtuoso list on
// every pick while the picker stays open.
function modelRowsListKey(input: ModelRowsListKeyInput): string {
  const { openVersion, hasQuery, query, activeProviderId } = input;
  const modeKey = hasQuery
    ? `search:${activeProviderId}:${query}`
    : `browse:${activeProviderId}`;
  return `${openVersion}:${modeKey}`;
}

function useLandingModelPickerHostStarting(
  embedding: HarnessModelPickerEmbedding | null,
  tileId: string,
): boolean {
  return useAwaitsHostOnStartPage(embedding === null && tileId === "landing");
}

function resolvePickerCreateProfileGate(
  hostStarting: boolean,
  hostIsLocal: boolean,
  state: ProviderCliState | undefined,
): { readonly disabled: boolean; readonly reason: string | undefined } {
  if (hostStarting) {
    return { disabled: true, reason: HOST_PROGRESS_IDLE_HEADING };
  }
  return resolveCreateProfileGate(hostIsLocal, state);
}

function retryModelsWhenReady(
  hostStarting: boolean,
  retryModels: (() => void) | null,
): (() => void) | null {
  return hostStarting ? null : retryModels;
}

function pickerLocalSignIn(input: {
  readonly state: ProvidersListResponse["providers"][number] | null;
  readonly providerLabel: string;
  readonly terminalLoginSurface: ProviderTerminalLoginSurface | null;
  readonly runTargetHostId: string | null;
  readonly hostUnavailableLabel: string | null;
  readonly onClosePicker: () => void;
  readonly onSignInInSettings: () => void;
}): ReactElement | null {
  const { state, runTargetHostId, hostUnavailableLabel, ...row } = input;
  if (
    runTargetHostId === null ||
    hostUnavailableLabel !== null ||
    state?.localSignIn?.needsSignIn !== true
  ) {
    return null;
  }
  return (
    <PickerLocalSignIn
      {...row}
      state={state}
      runTargetHostId={runTargetHostId}
    />
  );
}

/**
 * What the picker says where a list or its refresh is not to be had. Open on a
 * list that only the box's sleeping sandbox has, it starts the sandbox.
 */
function useModelListNotes(input: {
  readonly open: boolean;
  readonly hostUnavailableLabel: string | null;
  readonly target: SandboxRunTarget;
  readonly targetHostId: string | null;
  readonly harnessesLoading: boolean;
  readonly entry: GuiHarnessCatalogEntry | null;
  /** Traycer's cloud rows, which no sandbox is asked for. */
  readonly cloudTraycer: CloudTraycerModels | null;
}): {
  readonly listUnavailableLabel: string | null;
  readonly refreshDisabledReason: string | undefined;
} {
  const asleep = useHostAsleep(input.targetHostId);
  const label = "Models are listed once this sandbox is running.";
  const listUnavailableLabel = restingModelsLabel({
    ...input,
    fromCloud: input.cloudTraycer !== null && input.entry?.id === "traycer",
    asleep,
    label,
  });
  const start = use(AsleepSandboxContext)?.start ?? null;
  const needsSandbox =
    input.open &&
    input.hostUnavailableLabel === null &&
    listUnavailableLabel !== null;
  useEffect(() => {
    if (needsSandbox) start?.();
  }, [needsSandbox, start]);
  return {
    listUnavailableLabel,
    refreshDisabledReason: asleep ? label : (listUnavailableLabel ?? undefined),
  };
}

/**
 * A resting sandbox answers no list, and that is not a failure. What was last
 * read of it is still shown; the sentence stands where nothing was.
 */
function restingModelsLabel(args: {
  readonly hostUnavailableLabel: string | null;
  readonly target: SandboxRunTarget;
  readonly harnessesLoading: boolean;
  readonly entry: GuiHarnessCatalogEntry | null;
  readonly fromCloud: boolean;
  /** Whether the lists are the sandbox's own, which is asked nothing now. */
  readonly asleep: boolean;
  readonly label: string;
}): string | null {
  const { entry, label } = args;
  if (args.hostUnavailableLabel !== null) return args.hostUnavailableLabel;
  if (args.target !== "resting" || args.fromCloud || args.harnessesLoading)
    return null;
  if (entry === null || entry.modelsError !== null) return label;
  const unread =
    entry.available && !entry.modelsLoading && entry.models.length === 0;
  return args.asleep && unread ? label : null;
}

function harnessListFailed(failed: boolean, target: SandboxRunTarget): boolean {
  return failed && target !== "resting";
}

function modelPickerHostUnavailableLabel(args: {
  /** Says that the run target runs a Traycer this app can't connect to. */
  readonly tooOldNotice: string | null;
  readonly hostId: string | null;
  readonly hasRpcEndpoint: boolean;
  readonly reachability: HostReachability;
  readonly sandboxRunTarget: SandboxRunTarget;
  readonly hostStarting: boolean;
}): string | null {
  if (args.hostStarting) return HOST_PROGRESS_IDLE_HEADING;
  // A resting sandbox is not an offline host: its next message wakes it.
  if (args.sandboxRunTarget === "resting") return null;
  if (args.tooOldNotice !== null) return args.tooOldNotice;
  // The default requester can have an endpoint before its host is listed.
  // Only an explicit host binding uses the directory's offline verdict.
  if (args.hostId === null) {
    return args.hasRpcEndpoint ? null : "No device available";
  }
  if (args.hasRpcEndpoint && args.reachability.status !== "unreachable") {
    return null;
  }
  if (args.reachability.status === "checking") return "Checking device";
  if (args.reachability.status === "unreachable") {
    return `${hostLabelAtSentenceStart(args.reachability.hostLabel)} is offline`;
  }
  return `${hostLabelAtSentenceStart(args.reachability.hostLabel)} is starting`;
}
