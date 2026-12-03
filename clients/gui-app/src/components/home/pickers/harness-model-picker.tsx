import { useStore } from "zustand";
import { useChatOpencodeLine } from "@/hooks/harnesses/chat-opencode-line-context";
import {
  maxModeTooltipCopy,
  type MaxModeContext,
} from "@/components/home/data/model-max-mode";

import { Popover, PopoverTrigger } from "@/components/ui/popover";
import { HarnessModelPickerTriggerTooltip } from "@/components/home/pickers/harness-model-picker-trigger-tooltip";
import { Kbd } from "@/components/ui/kbd";
import { ShortcutHint } from "@/components/ui/shortcut-hint";
import { HarnessModelTrigger } from "@/components/home/pickers/harness-model-trigger";
import { useLayoutRegion } from "@/components/layout-editor/use-layout-region";
import { useComposerTileId } from "@/components/home/composer/composer-tile-hooks";
import { ComposerStagedSurfaceKeyContext } from "@/components/composer/composer-staged-surface-key";
import {
  selectableServiceTiersForModel,
  selectedServiceTierOption,
  serviceTierControlForModel,
  standardServiceTierLabel,
  findReasoningOptionsForModel,
  modelDisplayLabel,
  type HarnessModelSelection,
  type HarnessOption,
  type ModelOption,
  type ProviderId,
  type ReasoningLevel,
  type ReasoningLevelOption,
} from "@/components/home/data/landing-options";
import { useSurfaceActivity } from "@/components/home/composer/surface-activity-hooks";
import {
  chipModelName,
  type ComposerToolbarStore,
  type ComposerToolbarStoreState,
} from "@/stores/composer/composer-toolbar-store";
import type { ProviderTerminalLoginSurface } from "@/lib/providers/provider-terminal-login-surface";
import {
  applyProfileSelection,
  commitProfileSelection,
  commitSelection,
} from "@/stores/composer/commit-selection";
import { useComposerHarnessMemoryStore } from "@/stores/composer/composer-harness-memory-store";
import { useRememberedDefaultProfileId } from "@/hooks/providers/use-signed-out-terminal-default-account";
import { defaultProfileForSignedOutTerminal } from "@traycer-clients/shared/providers/provider-ambient-auth";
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
import { modelUltracodeOffered } from "@/components/home/data/model-ultracode";
import type { UltracodeFooterConfig } from "@/components/home/pickers/ultracode-footer-button";
import { useHarnessModelPickerState } from "@/components/home/pickers/harness-model-picker-state";
import {
  EMPTY_PREPARING_BY_HARNESS_ID,
  EMPTY_REMOVED_PROFILES_BY_HARNESS_ID,
  railEntryBrowseOnly,
  railEntryDegraded,
  railHarnessDegraded,
  removedProfilesForHarness,
  resolveActiveProfileForHarness,
  visibleRailEntries,
} from "@/components/home/pickers/harness-rail-providers";
import {
  providerPackBlocksExecution,
  providerPackPreparingByHarnessId,
  type ProviderPackPreparing,
} from "@/components/providers/provider-pack-readiness";
import { useProvidersEnsurePackForClient } from "@/hooks/providers/use-providers-ensure-pack-mutation";
import {
  profileDisplayLabel,
  removedProfilesForProvider,
  profileDropdownShown,
  resolveProfilePin,
  type RemovedProviderProfile,
} from "@/components/providers/provider-profile-model";
import { REMOVED_PROFILE_PIN_TEXT } from "@/components/providers/profile-sync-copy";
import { usePickerLeaderScope } from "@/components/home/pickers/use-picker-leader-scope";
import { handleHarnessModelPickerKeyDown } from "@/components/home/pickers/harness-model-picker-keyboard";
import {
  deriveHarnessModelPickerPresentation,
  formatReasoningPosition,
  modelPickerLabel,
  type ReasoningStep,
} from "@/components/home/pickers/harness-model-picker-presentation";
import type {
  ReasoningFooterConfig,
  ServiceTierFooterConfig,
} from "@/components/home/pickers/harness-model-picker-footers";
import { useSystemTabModalActions } from "@/stores/tabs/use-system-tab-modal";
import { useRegisterActiveModelPicker } from "@/hooks/command-palette/use-register-active-model-picker";
import { useBindingForAction } from "@/stores/settings/keybinding-store";
import { formatChordForDisplay } from "@/lib/keybindings/chord";
import { useRegionValue } from "@/lib/layout-overrides";
import type { ModelStyle, UltracodeStyle } from "@/lib/layout/layout-values";
import { useProvidersListForClient } from "@/hooks/providers/use-providers-list-query";
import { useProviderProfileEnablementPending } from "@/hooks/providers/use-providers-set-profile-enabled-mutation";
import { useHostClientForHostId } from "@/hooks/host/use-host-client-for-host-id";
import { useReactiveHostReadiness } from "@/hooks/host/use-reactive-host-readiness";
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
import { isProviderAmbientSignedOut } from "@/lib/providers/provider-ambient-auth";
import type { ProfileRowAdmission } from "@/components/providers/provider-profile-model";
import {
  paneActivationDeferProps,
  runAfterPaneActivationFocusIntent,
  usePaneActivationFocusIntent,
} from "@/components/epic-canvas/pane-activation";
import { useProvidersFocusStore } from "@/stores/settings/providers-focus-store";
import { useHostCredentialRefusal } from "@/hooks/host/use-host-credential-refusal";
import { useOnTeamSandbox } from "@/hooks/sandboxes/use-on-team-sandbox";
import { teamSandboxHarnessBlocked } from "@/lib/sandboxes/team-sandbox-harness";
import { withoutHiddenModelProviderRows } from "@/lib/providers/provider-hidden-model-providers";
import { isClaudeDefaultModel } from "@/lib/model-label";

export type { ReasoningFooterConfig, ServiceTierFooterConfig };

const EMPTY_MODELS: ReadonlyArray<ModelOption> = [];
// No working directory is scoped to the picker surface itself - this feeds
// the commands prewarm query below, where an empty set is the correct shape
// (see the comment at its call site).
const EMPTY_COMMANDS_WORKING_DIRECTORIES: ReadonlyArray<string> = [];
const EMPTY_DEGRADED_HARNESS_IDS: ReadonlySet<GuiHarnessId> = new Set();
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
 * panel leaves focus to Radix, which returns it to the face: the composer's
 * close hand-off (`focusActiveComposer()`) falls back to any registered
 * composer, which from inside Settings would pull a chat tab to the front.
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
export type OpenForHarness = (
  harnessId: GuiHarnessId,
  offeredAgents: ReadonlyArray<string> | null,
) => void;

interface HarnessModelPickerProps {
  readonly openForHarnessRef?: RefObject<OpenForHarness | null>;
  readonly presentation?: boolean;
  readonly maxModeContext: MaxModeContext;
  /** Per-composer toolbar store; the picker subscribes to the selection /
   *  reasoning / service-tier slices and dispatches through its actions. */
  store: ComposerToolbarStore;
  /**
   * Render the Fast-mode (service tier) footer. Chat surfaces show it; the
   * terminal launcher hides it (no service tier on TUI launches).
   */
  withServiceTier: boolean;
  /**
   * Render the thinking-effort footer. Every composer surface shows it. A
   * surface whose choice has no effort to carry hides it - a Settings judge
   * pick, for one, persists `(harness, model, profile)` and its request carries
   * no reasoning effort, so the control would take a choice and silently drop
   * it.
   */
  withReasoning: boolean;
  /** Per-chat control: false for bot, terminal and Settings selectors. */
  withUltracode: boolean;
  /**
   * When true, the provider rail and model rows are restricted to TUI-capable
   * harnesses (the terminal-launch surface), hiding GUI-only providers like
   * `traycer`. `false` shows every GUI harness (chat surfaces).
   */
  tuiOnly: boolean;
  lockedHarnessId: ProviderId | null;
  disabled: boolean;
  /**
   * When true, this picker registers as the active composer's toggle target
   * (the `composer.model-picker.toggle` shortcut + the palette's "Change model…"
   * command act on it) while its surface is active and it isn't disabled. The
   * main composer toolbar and the terminal launcher pass `true`; fork / add-node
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
   * keyed by `profileCommitId`. `null` for every caller except the TUI
   * continue-under-another-profile dialog, which overlays its bulk fork-
   * admission preflight verdicts here so an unshared profile renders
   * disabled with its rejection reason as a tooltip.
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
 *
 * Lifted to module scope rather than inlined in the `useMemo`: this branch was
 * the seventeenth in `HarnessModelPickerImpl`, one past the complexity ceiling,
 * and a decision this self-contained reads better named anyway.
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
  selectedModel: ModelOption | null,
): {
  readonly footer: UltracodeFooterConfig | null;
  readonly requested: boolean;
  /** How the chip draws the request (Layout ▸ Model ▸ Ultracode), or `null`. */
  readonly chip: UltracodeStyle | null;
} {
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
  const requested = withUltracode && ultracode && offered === true;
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
            ),
            onChange,
          }
        : null,
  };
}

function HarnessModelPickerImpl(props: HarnessModelPickerProps) {
  const {
    store,
    maxModeContext,
    withServiceTier,
    withReasoning,
    withUltracode,
    tuiOnly,
    lockedHarnessId,
    disabled,
    registerActivation,
    createProfileHostId,
    runTargetHostId,
    terminalLoginSurface,
    profileAdmission,
    embedding,
  } = props;
  const activityEnabled = useSurfaceActivity();
  const paneActivationFocusIntent = usePaneActivationFocusIntent();
  const selection = useStore(store, (s) => s.selection);
  const defaultsAccount = useStore(
    store,
    (s) => s.catalog.defaultsSignedOutAccount === true,
  );
  const catalogHostId = useStore(store, (s) => s.catalog.hostId);
  const selectedModel = useStore(store, (s) => s.selectedModel);
  const reasoning = useStore(store, (s) => s.reasoning);
  const serviceTier = useStore(store, (s) => s.serviceTier);
  const setReasoning = useStore(store, (s) => s.setReasoning);
  const setServiceTier = useStore(store, (s) => s.setServiceTier);
  const ultracodeControls = useUltracodePickerControls(
    store,
    withUltracode,
    selection,
    selectedModel,
  );
  // The footer configs were previously assembled (identically) by both the
  // chat toolbar and the terminal launcher; the picker is their only consumer,
  // so they are derived here in one place.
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
    activeProfileId,
    activeRowId,
    hoveredRowId,
    openVersion,
    offeredAgents,
    visibleOpen,
    handleOpenChange,
    openOnOfferedAgents,
    handleQueryChange,
    setActiveRailEntry,
    setActiveRowId,
    setHoveredRowId,
    closeOnly,
  } = useHarnessModelPickerState(
    selection.harnessId,
    selection.profileId,
    disabled,
  );
  const sandboxPick = useSandboxTraycerPick(
    store,
    selection.harnessId,
    offeredAgents,
  );
  const openForHarness = useOpenHarnessModels(
    props.openForHarnessRef,
    handleOpenChange,
    openOnOfferedAgents,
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
    if (activityEnabled || !visibleOpen) return;
    return runAfterPaneActivationFocusIntent(
      paneActivationFocusIntent,
      closeOnly,
    );
  }, [activityEnabled, closeOnly, paneActivationFocusIntent, visibleOpen]);

  // The composer's target host, resolved ONCE here and threaded into every
  // catalog/provider read below. `useHostClientForHostId` pins a non-null id
  // to a requester for that exact host (even when it currently matches the
  // app-wide default, so a later default-host switch can't move this picker
  // out from under its composer); `null` follows the mutable app-wide default,
  // which is the landing composer's own host by construction.
  const runTargetClient = useHostClientForHostId(runTargetHostId);
  const harnessesQuery = useGuiHarnessesQueryForClient(runTargetClient, {
    enabled: activityEnabled,
    subscribed: activityEnabled,
  });
  const providersQuery = useProvidersListForClient(runTargetClient, {
    enabled: activityEnabled,
    subscribed: activityEnabled,
  });
  const degradedHarnessIds = useMemo(
    () =>
      providersQuery.data === undefined
        ? EMPTY_DEGRADED_HARNESS_IDS
        : degradedHarnessIdsFromProviderStates(providersQuery.data.providers),
    [providersQuery.data],
  );
  // Managed-pack readiness, from the SAME `providers.list` response the rail
  // already reads for degraded/profile state - no extra query, no extra poll.
  const opencodeLine = useChatOpencodeLine();
  const preparingByHarnessId = useMemo(
    () =>
      providersQuery.data === undefined
        ? EMPTY_PREPARING_BY_HARNESS_ID
        : providerPackPreparingByHarnessId(
            providersQuery.data.providers,
            opencodeLine,
          ),
    [opencodeLine, providersQuery.data],
  );
  // Client-scoped on purpose: the rail renders the RUN-TARGET host's providers
  // (`providersQuery` above), so the retry must reach that same host. Going
  // through `useHostClient()` instead would bind the retry to whatever host
  // the surrounding tree happens to provide - a different host than the row
  // the user clicked.
  const ensurePack = useProvidersEnsurePackForClient(runTargetClient);
  const ensurePackMutate = ensurePack.mutate;
  // A real user gesture on a failed provider tab. This is the ONLY caller, and
  // it must stay that way: reaching the host through `providers.ensurePack` is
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
      const providerId = guiHarnessIdToProviderId(harnessId);
      if (providerId === null) return;
      ensurePackMutate({ providerId });
    },
    [ensurePackMutate],
  );
  const profilesByHarnessId = useMemo(
    () =>
      providersQuery.data === undefined
        ? EMPTY_PROFILES_BY_HARNESS_ID
        : profilesByHarnessIdFromProviderStates(providersQuery.data.providers),
    [providersQuery.data],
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
    { enabled: activityEnabled, subscribed: activityEnabled },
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
  const createProfileCredentialRefusal =
    useHostCredentialRefusal(createProfileHostId);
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
            restrictToTui(harnessesQuery.data.harnesses, tuiOnly),
          ),
    [harnessesQuery.data, tuiOnly],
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
  const selectedHarnessRefetchGate =
    activityEnabled &&
    hostAnswersSelectedHarness(selectedHarnessAvailable, sandboxPick);
  const selectedModelsQuery = useGuiHarnessModelsQueryForClient(
    runTargetClient,
    selection.harnessId,
    null,
    {
      profileId: selection.profileId,
      enabled: selectedHarnessRefetchGate,
      subscribed: activityEnabled,
    },
  );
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
  const selectedCommandsQueryRef = useRef(selectedCommandsQuery);
  const selectedHarnessRefetchGateRef = useRef(selectedHarnessRefetchGate);
  useEffect(() => {
    selectedModelsQueryRef.current = selectedModelsQuery;
    selectedCommandsQueryRef.current = selectedCommandsQuery;
    selectedHarnessRefetchGateRef.current = selectedHarnessRefetchGate;
  });
  // Shared by both intent effects below - a stable identity (empty deps) so
  // listing it as an effect dependency never itself retriggers them. Kept as
  // its own function (rather than inlined) so the guards are a single source of
  // truth and don't duplicate into both effect bodies.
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
    const models = selectedModelsQueryRef.current;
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
  // In terminal mode the rail/rows only offer TUI-capable harnesses; GUI-only
  // providers (e.g. `traycer`) are filtered out of the catalog up front so every
  // derived structure (active provider, rows, rail) inherits the restriction.
  // A sandbox refusal's remedy narrows it the same way, to what sandboxes run,
  // and lists Traycer's models from the cloud catalog: the picker's host may
  // have Traycer off, and its list says nothing about a sandbox.
  const cloudTraycer = useCloudTraycerModels(
    offeredAgents,
    sandboxPick.target !== null,
    catalogActive,
  );
  const catalogHarnesses = useMemo(
    () =>
      orderModelPickerHarnesses(
        withCloudTraycerModels(
          restrictToOffered(
            restrictToTui(catalog.harnesses, tuiOnly),
            offeredAgents,
          ),
          harnesses,
          cloudTraycer,
        ),
      ),
    [catalog.harnesses, cloudTraycer, harnesses, offeredAgents, tuiOnly],
  );
  const refreshCatalog = useRefreshHarnessCatalogForClient(runTargetClient);
  const runTargetReadiness = useReactiveHostReadiness(runTargetClient);
  const runTargetReachability = useHostReachability(
    runTargetHostId ?? UNKNOWN_HOST_PLACEHOLDER,
  );
  const hostUnavailableLabel = modelPickerHostUnavailableLabel(
    runTargetHostId,
    runTargetReadiness.hasRpcEndpoint,
    runTargetReachability,
    sandboxPick.target,
  );
  const handleRefreshCatalog = useCallback(async () => {
    await refreshCatalog();
  }, [refreshCatalog]);
  const selected = selectedModelsState({
    sandboxPick,
    hostModels: selectedModelsQuery.data?.models ?? EMPTY_MODELS,
    // "Pending" has to mean a fetch is actually coming. A disabled query with
    // no cached data reports `isPending` forever, so reading it raw would
    // leave an inactive surface spinning in place of its provider icon for a
    // fetch it is deliberately not making.
    hostModelsPending:
      selectedHarnessRefetchGate && selectedModelsQuery.isPending,
    hostAvailable: selectedHarnessAvailable,
    activityEnabled,
  });
  const selectedModels = selected.models;
  const modelsPending = selected.pending;
  const stagedModelName = useStore(store, (s) =>
    s.sandboxRunTarget === "staged" ? chipModelName(s) : "",
  );
  const harnessesPending = harnessesQueryPending(
    activityEnabled,
    runTargetClient,
    harnessesQuery.isPending,
  );
  const presentation = useMemo(
    () =>
      deriveHarnessModelPickerPresentation({
        selection,
        models: selectedModels,
        selectedModel,
        stagedModelName,
        reasoningFooter,
        serviceTierFooter,
        maxModeContext,
        harnessesPending,
        modelsPending,
        selectedHarnessAvailable: selected.available,
        selectedHarnessProfiles:
          profilesByHarnessId.get(selection.harnessId) ?? [],
        selectedHarnessRemovedProfiles: removedProfilesForHarness(
          removedProfilesByHarnessId,
          selection.harnessId,
        ),
      }),
    [
      harnessesPending,
      modelsPending,
      profilesByHarnessId,
      removedProfilesByHarnessId,
      reasoningFooter,
      selected.available,
      selectedModels,
      selectedModel,
      selection,
      serviceTierFooter,
      stagedModelName,
      maxModeContext,
    ],
  );
  const trimmedQuery = query.trim();
  const hasQuery = trimmedQuery.length > 0;

  const resolvedActiveProviderId = useMemo(
    () =>
      lockedHarnessId ??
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
      lockedHarnessId,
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
  const createProfileGate = resolveCreateProfileGate(
    createProfileCredentialRefusal,
    createProfileHostIsLocal,
    createProfileStateByHarnessId.get(resolvedActiveProviderId),
  );
  const rememberedDefaultProfile = useRememberedDefaultProfileId(
    catalogHostId,
    resolvedActiveProviderId,
  );
  const activePanelProfileId = useMemo(() => {
    if (defaultsAccount) {
      if (selection.harnessId === resolvedActiveProviderId) {
        return selection.profileId;
      }
      const providerId = guiHarnessIdToProviderId(resolvedActiveProviderId);
      const provider = providersQuery.data?.providers.find(
        (row) => row.providerId === providerId,
      );
      return provider === undefined
        ? null
        : defaultProfileForSignedOutTerminal(
            provider,
            rememberedDefaultProfile,
          );
    }
    return resolveActiveProfileForHarness({
      harnessId: resolvedActiveProviderId,
      profiles: profilesByHarnessId.get(resolvedActiveProviderId) ?? [],
      removedProfiles: removedProfilesForHarness(
        removedProfilesByHarnessId,
        resolvedActiveProviderId,
      ),
      browsedProfileId:
        activeProviderId === resolvedActiveProviderId
          ? activeProfileId
          : undefined,
      selectedProfileId:
        selection.harnessId === resolvedActiveProviderId
          ? selection.profileId
          : undefined,
    });
  }, [
    activeProfileId,
    activeProviderId,
    defaultsAccount,
    profilesByHarnessId,
    providersQuery.data,
    rememberedDefaultProfile,
    removedProfilesByHarnessId,
    resolvedActiveProviderId,
    selection.harnessId,
    selection.profileId,
  ]);
  const activeProvider = useBrowsedProviderCatalogEntry({
    runTargetClient,
    browsedProviderId: resolvedActiveProviderId,
    browsedProfileId: activePanelProfileId,
    catalogHarnesses,
    catalogActive,
    cloudTraycer,
  });
  // `focusTab` is the caller's, not this function's: a CTA that promises a
  // specific destination ("Set up CLI" -> the CLI candidates on General) has to
  // be able to name it. This used to end with an unconditional
  // `setFocusTab("usage")`, which silently overwrote whatever the call site had
  // just set - the CTA's own write landed first and lost. Required rather than
  // defaulted so every site states where it sends the user.
  function openProviderSettings(focusTab: string): void {
    // Settings has its own host scope. The picker may be following the
    // app-wide default (`runTargetHostId === null`), so hand Settings the
    // concrete host backing this picker rather than the follow-default
    // sentinel; otherwise a remembered Settings scope could win instead.
    const focusHostId =
      runTargetClient === null
        ? runTargetHostId
        : runTargetClient.getActiveHostId();
    closeOnly();
    const focus = useProvidersFocusStore.getState();
    focus.setProfileFocus({
      harnessId: resolvedActiveProviderId,
      hostId: focusHostId,
      // Provider settings uses the wire profile identity. The picker uses
      // `null` for that same ambient row at commit sites, so restore its wire
      // sentinel before handing the one-shot focus intent across surfaces.
      profileId: activePanelProfileId ?? "ambient",
      startSignIn: false,
    });
    focus.setFocusTab(focusTab);
    openSettings({
      section: "providers",
      resetToGeneral: false,
      tab: null,
      draft: null,
      hostId: null,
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

  // Falls back to the fallback harness list's label while the catalog hasn't
  // resolved the active provider yet (e.g. still loading).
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
  // Which profile each harness's rail dot reflects: the active provider's
  // browsed profile, plus the composer's already-committed selection's
  // profile when browsing a DIFFERENT provider (so its dot doesn't silently
  // reset to the ambient default while it's off screen). Every other harness
  // falls back to its own first selectable profile inside `visibleRailEntries`.
  const activeProfileIdByHarnessId = useMemo(() => {
    const map = new Map<GuiHarnessId, string | null>([
      [resolvedActiveProviderId, activePanelProfileId],
    ]);
    if (selection.harnessId !== resolvedActiveProviderId) {
      map.set(selection.harnessId, selection.profileId);
    }
    return map;
  }, [
    activePanelProfileId,
    resolvedActiveProviderId,
    selection.harnessId,
    selection.profileId,
  ]);
  // Rail entries: one per visible provider (see `visibleRailEntries`); the
  // rail no longer splits by profile - that lives in the profile dropdown.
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
        offeredAgents,
      }),
    [
      activeProfileIdByHarnessId,
      catalogHarnesses,
      degradedHarnessIds,
      harnesses,
      offeredAgents,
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
  const onTeamSandbox = useOnTeamSandbox(runTargetHostId);
  const selectRow = useCallback(
    (row: HarnessModelRow) => {
      if (disabled) {
        closeOnly();
        return;
      }
      // The keyboard path to a row a team sandbox does not offer: the row is
      // listed but not selectable.
      const entry = catalogHarnesses.find(
        (harness) => harness.id === row.harnessId,
      );
      if (
        entry !== undefined &&
        teamSandboxHarnessBlocked(entry.sandboxCredentialMode, onTeamSandbox)
      ) {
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
    [
      activePanelProfileId,
      catalogHarnesses,
      closeOnly,
      disabled,
      onTeamSandbox,
      store,
    ],
  );
  const handleRailEntryChange = useCallback(
    (providerId: ProviderId) => {
      // Locked fork (terminal): the harness is immovable - never switch off it.
      if (lockedHarnessId !== null && providerId !== lockedHarnessId) return;
      // The rail only ever targets a PROVIDER now (profile switching lives in
      // the strip) - resolve which profile browsing this provider should
      // land on: the reducer's already-browsed profile if it's still this
      // provider's (a same-provider re-click / no-op), else the committed
      // selection's profile if this provider is already selected, else the
      // provider's first selectable profile.
      const browsedProfileId =
        providerId === activeProviderId ? activeProfileId : undefined;
      const profiles = profilesByHarnessId.get(providerId) ?? [];
      // Only an AVAILABLE, non-degraded entry commits a switch (restoring its
      // remembered model/effort/tier, or landing on an embedding's own
      // model). A degraded / unavailable entry just browses the rail - the
      // panel shows its reauth / setup CTA, no commit. Nor does a provider
      // whose Terminal login is signed out beside two or more signed-in
      // profiles (the person picks). Nor does a provider a team sandbox does
      // not offer: the panel says so.
      const entry = railEntries.find(
        (candidate) => candidate.harness.id === providerId,
      );
      if (
        entry !== undefined &&
        entry.harness.available &&
        !entry.degraded &&
        !railEntryBrowseOnly(profiles) &&
        !teamSandboxHarnessBlocked(
          entry.harness.sandboxCredentialMode,
          onTeamSandbox,
        )
      ) {
        const resolvedProfileId = resolveActiveProfileForHarness({
          harnessId: providerId,
          profiles,
          removedProfiles: removedProfilesForHarness(
            removedProfilesByHarnessId,
            providerId,
          ),
          browsedProfileId,
          selectedProfileId:
            providerId === selection.harnessId
              ? selection.profileId
              : undefined,
        });
        // A rail click in a new composer chooses a provider. Only a profile
        // row click chooses its account.
        const state = store.getState();
        const profileId = profileForModelCommit(
          state,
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
        } else if (
          !state.catalog.defaultsSignedOutAccount &&
          resolvedProfileId !== selection.profileId
        ) {
          applyProfileSelection(store, resolvedProfileId);
        }
        setActiveRailEntry(providerId, resolvedProfileId);
        return;
      }
      setActiveRailEntry(providerId, browsedProfileId);
    },
    [
      activeProfileId,
      activeProviderId,
      embedding,
      lockedHarnessId,
      onTeamSandbox,
      profilesByHarnessId,
      railEntries,
      removedProfilesByHarnessId,
      selection.harnessId,
      selection.modelSlug,
      selection.profileId,
      setActiveRailEntry,
      store,
    ],
  );
  const handleProfileChange = useCallback(
    (providerId: ProviderId, profileId: string | null) => {
      // Mirrors `handleRailEntryChange`'s lock rule: while a fork lock is
      // active the strip stays interactive for the locked provider only.
      if (lockedHarnessId !== null && providerId !== lockedHarnessId) return;
      // A provider a team sandbox does not offer is only browsed, never
      // committed.
      const entry = catalogHarnesses.find(
        (harness) => harness.id === providerId,
      );
      if (
        entry !== undefined &&
        teamSandboxHarnessBlocked(entry.sandboxCredentialMode, onTeamSandbox)
      ) {
        setActiveRailEntry(providerId, profileId);
        return;
      }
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
        if (store.getState().catalog.hostId !== null) {
          useComposerHarnessMemoryStore
            .getState()
            .recordExplicitProfilePick(providerId, profileId);
        }
      }
      setActiveRailEntry(providerId, profileId);
    },
    [
      catalogHarnesses,
      embedding,
      lockedHarnessId,
      onTeamSandbox,
      setActiveRailEntry,
      store,
    ],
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

  // Type-to-filter is what a keyboard-driven user opens this for, and the
  // panel is opened often - every harness or model change. On a touch pointer
  // the same focus is a software keyboard over the list the tap was aiming at,
  // so the search stands down and waits to be tapped. Nothing is stranded:
  // the panel stays open with focus where the trigger left it, and closing
  // still returns the composer its caret. The pointer decides, not the
  // viewport and not the build.
  useEffect(() => {
    if (!visibleOpen || coarsePointer) return;
    const timer = window.setTimeout(() => {
      inputRef.current?.focus();
    }, 0);
    return () => {
      window.clearTimeout(timer);
    };
  }, [coarsePointer, visibleOpen]);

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

  // Active-composer registration: while this picker's surface is active and it
  // isn't disabled, expose its open/close toggle + current-selection summary to
  // the `composer.model-picker.toggle` shortcut and the palette's "Change model…"
  // command. `registerActivation` keeps fork / add-node dialog pickers out; the
  // registration hook ref-parks the controller, so per-render identity churn is
  // harmless.
  const modelPickerChord = useBindingForAction("composer.model-picker.toggle");
  const stagedSurfaceKey = use(ComposerStagedSurfaceKeyContext);
  const activationController = useMemo(
    () => ({
      toggle: () => handleOpenChange(!visibleOpen),
      getSurfaceKey: () => stagedSurfaceKey,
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
      stagedSurfaceKey,
    ],
  );
  useRegisterActiveModelPicker(
    registerActivation && activityEnabled && !disabled,
    activationController,
  );

  // Same test the shortcut registration above uses to keep fork / add-node
  // dialog pickers and the Auto-judge picker out - a genuine toolbar mount,
  // not every place this component is used as a plain picker.
  const modelHotspotInteractive = isModelHotspotInteractive(
    registerActivation,
    activityEnabled,
  );
  const tileId = useComposerTileId();
  const { ref: modelHotspotRef } = useLayoutRegion({
    regionId: "model",
    instanceId: tileId,
  });
  const selectedHarnessLabel = selectedHarness?.label ?? selection.harnessId;
  // Layout ▸ Composer ▸ Reasoning level. Read here rather than in the trigger
  // so the chip stays a pure function of its props, and both surfaces that
  // mount this picker (the chat composer, the terminal launcher) follow it.
  const reasoningIndicator = useRegionValue("model", "style");
  const tooltipLabel = (
    <HarnessModelPickerTooltip
      harnessLabel={selectedHarnessLabel}
      modelLabel={presentation.label}
      reasoningLabel={reasoningTooltipLabel(
        reasoningIndicator,
        presentation.reasoningLabel,
        presentation.reasoningStep,
      )}
      serviceTierTooltip={serviceTierTooltip(serviceTierFooter, selectedModel)}
      ultracodeRequested={ultracodeControls.requested}
      maxModeLabel={maxModeLabel(presentation.maxModeRequired)}
      profileLabel={profileTooltipLabel(
        selection.harnessId,
        profilesByHarnessId.get(selection.harnessId) ?? [],
        removedProfilesForHarness(
          removedProfilesByHarnessId,
          selection.harnessId,
        ),
        selection.profileId,
      )}
      shortcutLabel={
        modelPickerChord === null
          ? null
          : formatChordForDisplay(modelPickerChord)
      }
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
        isLoading={presentation.isLoading}
        disabled={disabled}
        labelDisplay={props.labelDisplay}
      />
    </HarnessModelPickerTriggerTooltip>
  );

  return (
    <Popover open={visibleOpen} onOpenChange={handleOpenChange}>
      <PopoverTrigger asChild>
        {pickerFace(embedding, composerFace)}
      </PopoverTrigger>
      <HarnessModelPickerPanel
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
        offeredAgents={offeredAgents}
        profilesByHarnessId={profilesByHarnessId}
        removedProfilesByHarnessId={removedProfilesByHarnessId}
        resolvedActiveProviderId={resolvedActiveProviderId}
        activeProfileId={activePanelProfileId}
        activeProfileIdByHarnessId={activeProfileIdByHarnessId}
        activeProviderProfiles={activeProviderProfiles}
        profileEnablementPending={activeProviderProfileEnablementPending}
        activeProviderState={activeProviderState}
        lockedHarnessId={lockedHarnessId}
        degradedHarnessIds={degradedHarnessIds}
        preparingByHarnessId={preparingByHarnessId}
        onRetryPack={handleRetryPack}
        catalogHarnessesLoading={catalog.harnessesLoading}
        onEntryChange={handleRailEntryChange}
        onProfileChange={handleProfileChange}
        onRefreshCatalog={handleRefreshCatalog}
        hostUnavailableLabel={hostUnavailableLabel}
        onOpenProviderSettings={openProviderSettings}
        onOpenHostUpdates={openHostUpdates}
        onClosePicker={closeOnly}
        listRef={listRef}
        listKey={listKey}
        visibleRows={visibleRows}
        hiddenModelProviders={hiddenModelProviders}
        selectedRowId={selectedRowId}
        effectiveActiveRowId={effectiveActiveRowId}
        hoveredRowId={hoveredRowId}
        initialTopMostItemIndex={initialTopMostItemIndex}
        catalogHarnessesError={catalog.harnessesError !== null}
        activeProvider={activeProvider}
        onHoverRow={setHoveredRowId}
        onActiveRow={setActiveRowId}
        onSelectRow={selectRow}
        reasoningFooter={reasoningFooter}
        ultracodeFooter={ultracodeControls.footer}
        reasoningPickerOpen={visibleOpen}
        serviceTierFooter={serviceTierFooter}
        maxModeContextKind={maxModeRowContextKind(maxModeContext)}
        maxModeRequired={presentation.maxModeRequired}
        createProfileHostId={createProfileHostId}
        runTargetHostId={runTargetHostId}
        terminalLoginSurface={terminalLoginSurface}
        createProfileDisabled={createProfileGate.disabled}
        createProfileDisabledReason={createProfileGate.reason}
        profileAdmission={profileAdmission}
        closeFocusesComposer={embedding === null}
        footer={seams.footer}
      />
    </Popover>
  );
}

/**
 * The embedding's optional seams, each `null` for a composer. Read in one
 * place so the component body carries one branch for them, not two.
 */
function embeddingSeams(embedding: HarnessModelPickerEmbedding | null): {
  readonly onOpenChange: ((open: boolean) => void) | null;
  readonly footer: ReactNode | null;
} {
  if (embedding === null) return { onOpenChange: null, footer: null };
  return { onOpenChange: embedding.onOpenChange, footer: embedding.footer };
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

function profileForModelCommit(
  state: ComposerToolbarStoreState,
  harnessId: ProviderId,
  browsedProfileId: string | null,
): string | null | undefined {
  if (!state.catalog.defaultsSignedOutAccount) return browsedProfileId;
  return harnessId === state.selection.harnessId
    ? state.selection.profileId
    : undefined;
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
  openOnOfferedAgents: (offeredAgents: ReadonlyArray<string>) => void,
  setActiveRailEntry: (
    providerId: ProviderId,
    profileId: string | null | undefined,
  ) => void,
): OpenForHarness {
  const open = useCallback(
    (
      harnessId: GuiHarnessId,
      offeredAgents: ReadonlyArray<string> | null,
    ): void => {
      if (offeredAgents === null) handleOpenChange(true);
      else openOnOfferedAgents(offeredAgents);
      setActiveRailEntry(harnessId, undefined);
    },
    [handleOpenChange, openOnOfferedAgents, setActiveRailEntry],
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

/** Fills an embedding's `closeRef` with the reducer's close; see its doc. */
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
  return props.presentation ? (
    <PresentationHarnessModelPicker {...props} />
  ) : (
    <HarnessModelPickerImpl {...props} />
  );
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
  harnessLabel,
  modelLabel,
  reasoningLabel,
  serviceTierTooltip,
  ultracodeRequested,
  maxModeLabel,
  profileLabel,
  shortcutLabel,
}: {
  readonly harnessLabel: string;
  readonly modelLabel: string;
  readonly reasoningLabel: string | null;
  readonly serviceTierTooltip: {
    readonly label: string;
    readonly value: string;
  } | null;
  readonly maxModeLabel: string | null;
  readonly ultracodeRequested: boolean;
  readonly profileLabel: string | null;
  readonly shortcutLabel: string | null;
}): ReactNode {
  return (
    <div className="flex min-w-0 flex-col gap-1 text-left">
      <div className="truncate font-medium">{modelLabel}</div>
      <TooltipSummaryRow label="Harness" value={harnessLabel} />
      {reasoningLabel === null ? null : (
        <TooltipSummaryRow label="Effort" value={reasoningLabel} />
      )}
      {serviceTierTooltip === null ? null : (
        <TooltipSummaryRow
          label={serviceTierTooltip.label}
          value={serviceTierTooltip.value}
        />
      )}
      {maxModeLabel === null ? null : (
        <div className="flex min-w-0 flex-col gap-0.5">
          <span className="text-background/70">Max Mode</span>
          <p className="whitespace-normal font-medium">{maxModeLabel}</p>
        </div>
      )}
      {ultracodeRequested ? <span>Ultracode requested</span> : null}
      {profileLabel === null ? null : (
        <TooltipSummaryRow label="Profile" value={profileLabel} />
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

function profileTooltipLabel(
  harnessId: GuiHarnessId,
  profiles: ReadonlyArray<ProviderProfile>,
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
  const pin = resolveProfilePin(profiles, removedProfiles, selectedProfileId);
  if (pin.kind === "removed") return REMOVED_PROFILE_PIN_TEXT;
  if (pin.kind === "terminal") return "Terminal account";
  const activeProfile = pin.kind === "row" ? pin.profile : profiles.at(0);
  if (activeProfile === undefined) return null;
  return profileDisplayLabel(activeProfile);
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
 */
function useBrowsedProviderCatalogEntry(input: {
  readonly runTargetClient: HostClient<HostRpcRegistry> | null;
  readonly browsedProviderId: ProviderId;
  readonly browsedProfileId: string | null;
  readonly catalogHarnesses: ReadonlyArray<GuiHarnessCatalogEntry>;
  readonly catalogActive: boolean;
  /** Traycer's cloud rows, which no host is asked for; `null` off a sandbox. */
  readonly cloudTraycer: CloudTraycerModels | null;
}): GuiHarnessCatalogEntry | null {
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
  return useMemo(() => {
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
}

// Restrict to harnesses whose adapter advertises a TUI surface. Runtime
// capability (`modes`) is the source of truth for the terminal launcher.
function isTuiCapable(harness: HarnessOption): boolean {
  return harness.modes.includes("tui");
}

// Narrow a harness list to the TUI-capable subset when `tuiOnly`, else pass it
// through. Shared by the rail/fallback and catalog derivations so the filter
// rule lives in one place. Generic so it preserves catalog-entry subtypes.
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

function restrictToTui<T extends HarnessOption>(
  harnesses: ReadonlyArray<T>,
  tuiOnly: boolean,
): ReadonlyArray<T> {
  return tuiOnly ? harnesses.filter(isTuiCapable) : harnesses;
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
 * it, and a resting sandbox answers nothing at all. Not while the picker is
 * narrowed to agents that leave Traycer out (`cloudTraycerOffered`).
 */
function useSandboxTraycerPick(
  store: ComposerToolbarStore,
  harnessId: ProviderId,
  offeredAgents: ReadonlyArray<string> | null,
): SandboxTraycerPick {
  const target = useStore(store, (s) => s.sandboxRunTarget);
  const models = useStore(store, (s) => s.catalog.models);
  const modelsLoaded = useStore(store, (s) => s.catalog.modelsLoaded);
  const fromCloud =
    harnessId === "traycer" &&
    cloudTraycerOffered(offeredAgents, target !== null);
  return { target, models: fromCloud ? models : null, modelsLoaded };
}

/** Whether the run-target host is the one to ask for the selected models. */
function hostAnswersSelectedHarness(
  hostAvailable: boolean,
  sandboxPick: SandboxTraycerPick,
): boolean {
  return hostAvailable && sandboxPick.models === null;
}

/** The selected harness's models, from the cloud for a sandbox's Traycer pick. */
function selectedModelsState(input: {
  readonly sandboxPick: SandboxTraycerPick;
  readonly hostModels: ReadonlyArray<ModelOption>;
  readonly hostModelsPending: boolean;
  readonly hostAvailable: boolean;
  readonly activityEnabled: boolean;
}): {
  readonly models: ReadonlyArray<ModelOption>;
  readonly pending: boolean;
  readonly available: boolean;
} {
  const { sandboxPick } = input;
  if (sandboxPick.models === null) {
    return {
      models: input.hostModels,
      pending: input.hostModelsPending,
      available: input.hostAvailable,
    };
  }
  return {
    models: sandboxPick.models,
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
 * Whether Traycer is answered from the cloud catalog. A picker narrowed to
 * what sandboxes run (`offeredAgents`) follows that list, so a catalogue that
 * leaves Traycer out never gets it back. Unnarrowed, it is whenever the
 * composer sends to a sandbox.
 */
function cloudTraycerOffered(
  offeredAgents: ReadonlyArray<string> | null,
  sendsToSandbox: boolean,
): boolean {
  return offeredAgents === null
    ? sendsToSandbox
    : offeredAgents.includes("traycer");
}

/**
 * The cloud catalog's Traycer models while Traycer is answered from there
 * (`cloudTraycerOffered`); `null` otherwise, and nothing is read. Read only
 * while the picker's catalog is active.
 */
function useCloudTraycerModels(
  offeredAgents: ReadonlyArray<string> | null,
  sendsToSandbox: boolean,
  catalogActive: boolean,
): CloudTraycerModels | null {
  const sandboxTraycer = cloudTraycerOffered(offeredAgents, sendsToSandbox);
  const query = useSandboxTraycerModels(catalogActive && sandboxTraycer);
  const { data, error, isPending } = query;
  return useMemo(
    (): CloudTraycerModels | null =>
      sandboxTraycer
        ? {
            models: data ?? EMPTY_CLOUD_MODELS,
            loading: isPending,
            error,
          }
        : null,
    [data, error, isPending, sandboxTraycer],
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

function restrictToOffered<T extends HarnessOption>(
  harnesses: ReadonlyArray<T>,
  offeredAgents: ReadonlyArray<string> | null,
): ReadonlyArray<T> {
  return offeredAgents === null
    ? harnesses
    : harnesses.filter((harness) => offeredAgents.includes(harness.id));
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
): ReadonlyArray<T> {
  return sortGuiHarnessesByProviderOrder(harnesses);
}

function degradedHarnessIdsFromProviderStates(
  providers: ReadonlyArray<ProviderCliState>,
): ReadonlySet<GuiHarnessId> {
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
  // behind a runnable bundled binary. Treating that as unselectable here while
  // the rail deliberately renders its tab as selectable made the two disagree -
  // the tab drew a shortcut badge, accepted the click, committed the selection,
  // and then this function recomputed and threw it away. The user saw the tab
  // bounce back, once per provider, for as long as the queue took to drain.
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
  // on, so this picks one for the user. ORDER used to answer this by accident:
  // degraded providers sank to the bottom of `orderModelPickerHarnesses`, so
  // the first selectable entry was a ready one whenever a ready one existed.
  // Order no longer says anything about runnability (a late verdict must not
  // move a row), so the preference is stated here instead of being inherited
  // from a sort. Without it, opening the picker on a fresh boot could land on
  // whichever signed-out provider happens to come first in canonical order and
  // show its reauth panel while a signed-in provider sits one tab away.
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

function modelPickerHostUnavailableLabel(
  hostId: string | null,
  hasRpcEndpoint: boolean,
  reachability: HostReachability,
  sandboxRunTarget: SandboxRunTarget,
): string | null {
  // A resting sandbox is not an offline host: its next message wakes it.
  if (sandboxRunTarget === "resting") return null;
  if (hasRpcEndpoint && reachability.status !== "unreachable") {
    return null;
  }
  if (hostId === null) return "No device available";
  if (reachability.status === "checking") return "Checking device";
  if (reachability.status === "unreachable") {
    return `${hostLabelAtSentenceStart(reachability.hostLabel)} is offline`;
  }
  return `${hostLabelAtSentenceStart(reachability.hostLabel)} is starting`;
}
