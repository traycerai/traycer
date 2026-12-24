import { PickerPopoverContent } from "@/components/home/pickers/picker-popover";
import { useCoarsePointerOpenAutoFocus } from "@/hooks/ui/use-coarse-pointer-open-autofocus";
import { useComposerFocusSurfaceId } from "@/components/home/composer/composer-focus-surface-context";
import {
  focusRegisteredActiveComposer,
  focusRegisteredComposerSurface,
} from "@/lib/composer/composer-focus-registry";
import { LEADER_SCOPE_MODEL_PICKER } from "@/lib/keybindings/leader-scope";
import { HarnessModelPickerSearch } from "@/components/home/pickers/harness-model-picker-search";
import { HarnessModelPickerList } from "@/components/home/pickers/harness-model-picker-list";
import { ProviderRail } from "@/components/home/pickers/harness-model-picker-group";
import {
  PickerProviderAuthLine,
  PickerTerminalSetupGuidance,
} from "@/components/home/pickers/harness-model-picker-auth-line";
import { PickerProfileDropdown } from "@/components/home/pickers/picker-profile-dropdown";
import type { ProfileDropdownOpenHandle } from "@/components/providers/profile-dropdown";
import { TerminalAccountFirstMention } from "@/components/home/pickers/terminal-account-first-mention";
import { isProfileUsageSidecarTarget } from "@/components/providers/profile-usage-sidecar-target";
import {
  applyAccountWrite,
  captureAccountWriteLifetime,
} from "@/lib/persist/preference-storage";
import { useProviderProfileAddFlowStore } from "@/stores/settings/provider-profile-add-flow-store";
import { pickerProfileShortcutHintForIndex } from "@/components/home/pickers/harness-model-picker-shortcut-hint";
import type {
  HarnessOption,
  ProviderId,
} from "@/components/home/data/landing-options";
import type { GuiHarnessId } from "@traycer/protocol/host/index";
import type {
  ProviderCliState,
  ProviderProfile,
} from "@traycer/protocol/host/provider-schemas";
import {
  profileDropdownShown,
  profileSignInWithheld,
  resolvedProfileRow,
  type ProfileRowAdmission,
  type RemovedProviderProfile,
} from "@/components/providers/provider-profile-model";
import { removedProfilesForHarness } from "@/components/home/pickers/harness-rail-providers";
import { guiHarnessIdToProviderId } from "@/lib/provider-ordering";
import type { GuiHarnessCatalogEntry } from "@/hooks/harnesses/use-gui-harness-catalog";
import type { ProviderPackPreparing } from "@/components/providers/provider-pack-readiness";
import type { HarnessModelRow } from "@/components/home/data/harness-model-search";
import type { ProviderTerminalLoginSurface } from "@/lib/providers/provider-terminal-login-surface";
import type { VirtuosoHandle } from "react-virtuoso";
import {
  use,
  useCallback,
  useRef,
  type ComponentProps,
  useState,
  type KeyboardEvent,
  type ReactElement,
  type ReactNode,
  type RefObject,
} from "react";
import { InsideDialogContext } from "@/components/ui/inside-dialog-context";
import { useStatusBarVisible } from "@/lib/layout-overrides";
import { cn } from "@/lib/utils";
import {
  HarnessModelPickerModelSettingsFooter,
  type ReasoningFooterConfig,
  type ServiceTierFooterConfig,
} from "@/components/home/pickers/harness-model-picker-footers";
import type { MaxModeContext } from "@/components/home/data/model-max-mode";
import {
  UltracodeFooterButton,
  type UltracodeFooterConfig,
} from "@/components/home/pickers/ultracode-footer-button";

/**
 * What the picker's body draws from. Props only: the live picker feeds it from
 * the host catalog, the layout editor's sample canvas from sample data
 * (`sample-model-picker.tsx`).
 */
export interface HarnessModelPickerPanelBodyProps {
  readonly hasQuery: boolean;
  readonly listboxId: string;
  readonly idPrefix: string;
  readonly inputRef: RefObject<HTMLInputElement | null>;
  readonly query: string;
  readonly onQueryChange: (next: string) => void;
  readonly activeProviderLabel: string;
  readonly activeDescendant: string | undefined;
  readonly catalogHarnesses: ReadonlyArray<HarnessOption>;
  readonly fallbackHarnesses: ReadonlyArray<HarnessOption>;
  readonly profilesByHarnessId: ReadonlyMap<
    GuiHarnessId,
    ReadonlyArray<ProviderProfile>
  >;
  readonly removedProfilesByHarnessId: ReadonlyMap<
    GuiHarnessId,
    readonly RemovedProviderProfile[]
  >;
  readonly resolvedActiveProviderId: ProviderId;
  readonly activeProfileId: string | null;
  readonly localPinLabel?: string | null;
  readonly runTargetComputerName?: string | null;
  readonly activeProfileIdByHarnessId: ReadonlyMap<GuiHarnessId, string | null>;
  readonly activeProviderProfiles: ReadonlyArray<ProviderProfile>;
  readonly profileEnablementPending: (profileId: string | null) => boolean;
  /** The browsed provider's CLI state, for the ambient-auth line shown when
   *  the account dropdown is not (`profileDropdownShown`). `null` when
   *  `providers.list` hasn't resolved it. */
  readonly activeProviderState: ProviderCliState | null;
  readonly degradedHarnessIds: ReadonlySet<GuiHarnessId>;
  readonly preparingByHarnessId: ReadonlyMap<
    GuiHarnessId,
    ProviderPackPreparing
  >;
  readonly catalogHarnessesLoading: boolean;
  readonly onEntryChange: (providerId: ProviderId) => void;
  readonly onRetryPack: (providerId: ProviderId) => void;
  readonly onProfileChange: (
    providerId: ProviderId,
    profileId: string | null,
  ) => void;
  readonly onRefreshCatalog: () => Promise<void>;
  readonly hostUnavailableLabel: string | null;
  readonly onOpenProviderSettings: (focusTab: string) => void;
  readonly onOpenHostUpdates: () => void;
  /** Closes the picker popover without opening Settings - used by the profile
   *  dropdown's "Add a profile" row, which opens the add-profile flow in
   *  its own global host, not Settings. */
  readonly onClosePicker: () => void;
  /** Starts a sign-in of one of the browsed provider's accounts. */
  readonly onSignInProfile: ((profileId: string | null) => void) | null;
  readonly localSignIn?: ReactElement | null;
  /** Lists the browsed account's models again; see `ModelRowsState`. */
  readonly onRetryModels: (() => void) | null;
  readonly listRef: RefObject<VirtuosoHandle | null>;
  readonly listKey: string;
  readonly visibleRows: ReadonlyArray<HarnessModelRow>;
  /** The browsed provider's model providers hidden in Settings. */
  readonly hiddenModelProviders: ReadonlySet<string>;
  readonly selectedRowId: string;
  readonly effectiveActiveRowId: string;
  readonly hoveredRowId: string;
  readonly initialTopMostItemIndex: {
    index: number;
    align: "center" | "end" | "start";
    behavior: "auto";
  };
  readonly catalogHarnessesError: boolean;
  readonly activeProvider: GuiHarnessCatalogEntry | null;
  readonly onHoverRow: (rowId: string) => void;
  readonly onActiveRow: (rowId: string) => void;
  readonly onSelectRow: (row: HarnessModelRow) => void;
  readonly reasoningFooter: ReasoningFooterConfig | null;
  readonly ultracodeFooter: UltracodeFooterConfig | null;
  /** The picker's `visibleOpen`, for the footer's max treatment. */
  readonly reasoningPickerOpen: boolean;
  readonly serviceTierFooter: ServiceTierFooterConfig | null;
  readonly maxModeContextKind?: MaxModeContext["kind"];
  readonly maxModeRequired?: boolean;
  /** The host "Add a profile" creates on - see `HarnessModelPicker`'s
   *  prop of the same name. */
  readonly createProfileHostId: string | null;
  /** Exact host where the next run executes. Never inferred from the create
   *  profile scope, even though current call sites intentionally pass both. */
  readonly runTargetHostId: string | null;
  /** Where a provider's setup terminal lands - see `HarnessModelPicker`'s
   *  prop of the same name. */
  readonly terminalLoginSurface: ProviderTerminalLoginSurface | null;
  readonly createProfileDisabled: boolean;
  readonly createProfileDisabledReason: string | undefined;
  /** Per-row admission override for the active provider's profile strip -
   *  see `HarnessModelPicker`'s prop of the same name. */
  readonly profileAdmission: ReadonlyMap<
    string | null,
    ProfileRowAdmission
  > | null;
  /** No account dropdown, sign-in line or account dot on the rail: for a
   *  picker whose list is every account's. */
  readonly hideAccountControls?: boolean;
  /** Above the search field. */
  readonly header?: ReactNode;
  /** In place of the search field and everything beside the rail. */
  readonly content?: ReactNode;
}

interface HarnessModelPickerPanelProps extends HarnessModelPickerPanelBodyProps {
  /** Which of the trigger's edges the popover lines up with. */
  readonly align: "start" | "end";
  readonly sandboxPicker: ReactNode;
  readonly trimmedQuery: string;
  readonly onKeyDown: (event: KeyboardEvent<HTMLElement>) => void;
  /**
   * Hand focus to the active composer's editor on close. `false` for an
   * embedded picker (`HarnessModelPickerEmbedding`): Radix's own restore
   * returns focus to the surface's face instead.
   */
  readonly closeFocusesComposer: boolean;
  /** An embedding's own footer, under the effort footer; `null` for none. */
  readonly footer: ReactNode | null;
}

/**
 * The picker's own box: search, rail, list and effort footer. A composer's
 * popover IS this box; an embedding's footer goes under it rather than inside
 * it, so the popover grows by the footer and the list keeps the composer's
 * height. Written once so the two can never disagree.
 */
const PICKER_BODY_HEIGHT =
  "h-[min(var(--radix-popover-content-available-height),23rem)]";

/**
 * Six models' room. The box takes the height its side has, so without a least
 * height it always fits there, however little of the list is left.
 */
const PICKER_LEAST_HEIGHT = "min-h-[min(19rem,40dvh)]";

/** What the picker keeps from the window's edges, and from the status bar. */
const PICKER_EDGE_PX = 12;
const STATUS_BAR_PX = 25;

/** The picker's popover: the body in its Radix surface. */
export function HarnessModelPickerPanel(props: HarnessModelPickerPanelProps) {
  const composerSurfaceId = useComposerFocusSurfaceId();
  const { contentRef, onOpenAutoFocus: coarseOpenAutoFocus } =
    useCoarsePointerOpenAutoFocus();
  const {
    align,
    sandboxPicker,
    trimmedQuery,
    onQueryChange,
    onKeyDown,
    closeFocusesComposer,
    footer,
    ...body
  } = props;
  const statusBarShown = useStatusBarVisible();
  const insideDialog = use(InsideDialogContext);

  return (
    <PickerPopoverContent
      sheetTitle="Model"
      // Above the composer, clear of the rows under it. A dialog's prompt has
      // nothing under it to cover, and would be covered itself; a settings
      // field's picker (`align="start"`) hangs under its field.
      side={insideDialog || align === "start" ? "bottom" : "top"}
      align={align}
      sideOffset={8}
      collisionPadding={{
        top: PICKER_EDGE_PX,
        left: PICKER_EDGE_PX,
        right: PICKER_EDGE_PX,
        bottom: PICKER_EDGE_PX + (statusBarShown ? STATUS_BAR_PX : 0),
      }}
      role="dialog"
      aria-label="Select model"
      // Opts this popover out of the keybinding provider's dialog block so the
      // picker's leader-digit shortcuts fire while it's open (see
      // `isAnyDialogOpen` in keybinding-provider.tsx).
      data-leader-scope={LEADER_SCOPE_MODEL_PICKER}
      layout="panel"
      className={cn(
        footer === null && sandboxPicker === null
          ? cn(PICKER_BODY_HEIGHT, PICKER_LEAST_HEIGHT)
          : "max-h-[var(--radix-popover-content-available-height)]",
        "w-[min(86vw,32rem)]",
      )}
      // Return focus to the active composer editor (not the trigger pill) on
      // close so the user can keep typing after picking a model. No-op when no
      // composer currently owns focus (e.g. the terminal launcher, or a split
      // partner whose editor is not active), where Radix's default focus
      // restore stands. An embedded picker never asks, keeping focus on its own
      // trigger instead of pulling an active chat composer to the front.
      onCloseAutoFocus={(event) => {
        if (!closeFocusesComposer) return;
        const focused =
          composerSurfaceId !== null
            ? focusRegisteredComposerSurface(composerSurfaceId)
            : focusRegisteredActiveComposer();
        if (focused) event.preventDefault();
      }}
      ref={contentRef}
      // The search field is the first tabbable descendant, so Radix's own
      // open-autofocus takes it whether or not the panel's search effect runs.
      // Both halves have to move together or the gate is a no-op.
      onOpenAutoFocus={coarseOpenAutoFocus}
      onKeyDown={(event) => {
        if (
          sandboxPicker !== null ||
          isInsideEmbeddingFooter(event.target) ||
          isInsideSpeedMenu(event.target)
        ) {
          return;
        }
        onKeyDown(event);
      }}
      onEscapeKeyDown={(event) => {
        if (trimmedQuery.length === 0) return;
        event.preventDefault();
        onQueryChange("");
      }}
      onInteractOutside={(event) => {
        if (isProfileUsageSidecarTarget(event.target)) event.preventDefault();
      }}
    >
      {sandboxPicker ??
        (footer === null ? (
          <HarnessModelPickerPanelBody
            {...body}
            onQueryChange={onQueryChange}
          />
        ) : (
          <>
            <div className={cn("flex min-h-0 flex-col", PICKER_BODY_HEIGHT)}>
              <HarnessModelPickerPanelBody
                {...body}
                onQueryChange={onQueryChange}
              />
            </div>
            <div data-picker-embedding-footer="" className="shrink-0">
              {footer}
            </div>
          </>
        ))}
    </PickerPopoverContent>
  );
}

/** The search field, the provider rail, the account line, the list and the footer. */
export function HarnessModelPickerPanelBody(
  props: HarnessModelPickerPanelBodyProps,
) {
  const {
    hasQuery,
    listboxId,
    idPrefix,
    inputRef,
    query,
    onQueryChange,
    activeProviderLabel,
    activeDescendant,
    catalogHarnesses,
    fallbackHarnesses,
    profilesByHarnessId,
    removedProfilesByHarnessId,
    resolvedActiveProviderId,
    activeProfileId,
    localPinLabel = null,
    runTargetComputerName,
    activeProfileIdByHarnessId,
    activeProviderProfiles,
    profileEnablementPending,
    activeProviderState,
    degradedHarnessIds,
    preparingByHarnessId,
    catalogHarnessesLoading,
    onEntryChange,
    onRetryPack,
    onProfileChange,
    onRefreshCatalog,
    hostUnavailableLabel,
    onOpenProviderSettings,
    onOpenHostUpdates,
    onClosePicker,
    onSignInProfile,
    localSignIn = null,
    onRetryModels,
    listRef,
    listKey,
    visibleRows,
    hiddenModelProviders,
    selectedRowId,
    effectiveActiveRowId,
    hoveredRowId,
    initialTopMostItemIndex,
    catalogHarnessesError,
    activeProvider,
    onHoverRow,
    onActiveRow,
    onSelectRow,
    reasoningFooter,
    ultracodeFooter,
    reasoningPickerOpen,
    serviceTierFooter,
    maxModeContextKind,
    maxModeRequired,
    createProfileHostId,
    runTargetHostId,
    terminalLoginSurface,
    createProfileDisabled,
    createProfileDisabledReason,
    profileAdmission,
    hideAccountControls = false,
    header,
    content,
  } = props;
  const openAddProfile = useProviderProfileAddFlowStore(
    (state) => state.openForHarness,
  );
  const [profileDropdownContainer, setProfileDropdownContainer] =
    useState<HTMLDivElement | null>(null);
  const bindProfileDropdownContainer = useCallback(
    (node: HTMLDivElement | null) => {
      setProfileDropdownContainer(node);
    },
    [],
  );
  const activeRemovedProfiles = removedProfilesForHarness(
    removedProfilesByHarnessId,
    resolvedActiveProviderId,
  );
  const profileDropdown = useRef<ProfileDropdownOpenHandle>(null);
  const showsProfileDropdown = pickerShowsProfileDropdown({
    hideAccountControls,
    localPinLabel,
    harnessId: resolvedActiveProviderId,
    profiles: profilesByHarnessId.get(resolvedActiveProviderId),
    removedProfiles: activeRemovedProfiles,
    activeProfileId,
  });
  const browsedProfileRow = resolvedProfileRow(
    activeProviderProfiles,
    activeRemovedProfiles,
    activeProfileId,
  );

  return (
    <>
      {header}
      {content === undefined ? (
        <HarnessModelPickerSearch
          inputRef={inputRef}
          value={query}
          onChange={onQueryChange}
          providerLabel={activeProviderLabel}
          listboxId={listboxId}
          activeDescendant={activeDescendant}
        />
      ) : null}
      {/* The provider rail stays mounted while searching: search is local to the
          active harness, so the rail keeps its role as the only way to switch
          scope. The grid is always two columns - no width jump on query. */}
      <div className="grid min-h-0 flex-1 grid-cols-[3rem_minmax(0,1fr)] overflow-hidden">
        <ProviderRail
          harnesses={catalogHarnesses}
          fallbackHarnesses={fallbackHarnesses}
          profilesByHarnessId={profilesByHarnessId}
          removedProfilesByHarnessId={removedProfilesByHarnessId}
          activeProviderId={resolvedActiveProviderId}
          activeProfileIdByHarnessId={activeProfileIdByHarnessId}
          degradedHarnessIds={degradedHarnessIds}
          preparingByHarnessId={preparingByHarnessId}
          pending={catalogHarnessesLoading}
          onEntryChange={onEntryChange}
          onRetryPack={onRetryPack}
          onRefresh={onRefreshCatalog}
          refreshDisabledReason={hostUnavailableLabel ?? undefined}
          onOpenProviderSettings={onOpenProviderSettings}
          hideAccountDots={hideAccountControls}
        />
        <div
          ref={bindProfileDropdownContainer}
          className="group/model-pane flex min-h-0 min-w-0 flex-col overflow-hidden"
        >
          {content === undefined ? (
            <>
              {/* The dropdown is the picker's second interaction level: only when
                `profileDropdownShown` (a removed pin, a pin the answered list
                does not resolve, one row of a provider that can have
                profiles, two rows of any other), and
                it persists while typing - search stays scoped to the active
                provider+profile pair. Otherwise the same slot carries the
                ambient-auth line instead, so account identity has one home
                either way. */}
              {showsProfileDropdown ? (
                <>
                  <div className="shrink-0 border-b p-2">
                    <PickerProfileDropdown
                      key={resolvedActiveProviderId}
                      onManageProfiles={() => onOpenProviderSettings("usage")}
                      onSignInProfile={onSignInProfile}
                      providerId={resolvedActiveProviderId}
                      providerLabel={activeProviderLabel}
                      profiles={activeProviderProfiles}
                      activeProfileId={activeProfileId}
                      localPinLabel={localPinLabel}
                      computerName={runTargetComputerName}
                      onSelectProfile={(profileId) =>
                        onProfileChange(resolvedActiveProviderId, profileId)
                      }
                      onCreateProfile={() => {
                        onClosePicker();
                        // The sign-in can outlast a Clear or an account switch.
                        const lifetime = captureAccountWriteLifetime();
                        openAddProfile(
                          resolvedActiveProviderId,
                          createProfileHostId,
                          (profileId) => {
                            applyAccountWrite(lifetime, () =>
                              onProfileChange(
                                resolvedActiveProviderId,
                                profileId,
                              ),
                            );
                          },
                        );
                      }}
                      createProfileDisabled={createProfileDisabled}
                      createProfileDisabledReason={createProfileDisabledReason}
                      shortcutHintForIndex={pickerProfileShortcutHintForIndex}
                      profileEnablementPending={profileEnablementPending}
                      contentContainer={profileDropdownContainer}
                      inputRef={inputRef}
                      runTargetHostId={runTargetHostId}
                      admissionByProfileId={profileAdmission}
                      openHandle={profileDropdown}
                    />
                    {/* The Personal sign-in hint. */}
                    <TerminalAccountFirstMention
                      named={activeProviderProfiles.some(
                        (profile) => profile.kind === "ambient",
                      )}
                      runTargetHostId={runTargetHostId}
                    />
                  </div>
                  {localSignIn ?? (
                    <PickerTerminalSetupGuidance
                      selectedProfile={browsedProfileRow}
                      state={activeProviderState}
                      harness={activeProvider}
                      terminalLoginSurface={terminalLoginSurface}
                      runTargetHostId={runTargetHostId}
                      onClosePicker={onClosePicker}
                    />
                  )}
                </>
              ) : (
                (localSignIn ?? (
                  <AmbientAuthLine
                    hidden={hideAccountControls}
                    state={activeProviderState}
                    harness={activeProvider}
                    terminalLoginSurface={terminalLoginSurface}
                    runTargetHostId={runTargetHostId}
                    onClosePicker={onClosePicker}
                  />
                ))
              )}
              {/* The profile menu opens in this pane, and its edge would cut
                  through a model's name. */}
              <div className="min-h-0 flex-1 overflow-hidden group-has-[[data-slot=dropdown-menu-content]]/model-pane:invisible">
                <HarnessModelPickerList
                  idPrefix={idPrefix}
                  listboxId={listboxId}
                  listRef={listRef}
                  listKey={listKey}
                  rows={visibleRows}
                  hiddenModelProviders={hiddenModelProviders}
                  maxModeContextKind={maxModeContextKind ?? "none"}
                  selectedRowId={selectedRowId}
                  activeRowId={effectiveActiveRowId}
                  hoveredRowId={hoveredRowId}
                  hasQuery={hasQuery}
                  query={query}
                  onClearQuery={() => {
                    onQueryChange("");
                    inputRef.current?.focus();
                  }}
                  initialTopMostItemIndex={initialTopMostItemIndex}
                  catalogLoading={catalogHarnessesLoading}
                  catalogError={catalogHarnessesError}
                  hostUnavailableLabel={hostUnavailableLabel}
                  activeProvider={activeProvider}
                  activeProviderState={activeProviderState}
                  localSignInShown={localSignIn !== null}
                  onHover={onHoverRow}
                  onActive={onActiveRow}
                  onSelect={onSelectRow}
                  onOpenProviderSettings={onOpenProviderSettings}
                  onOpenHostUpdates={onOpenHostUpdates}
                  terminalLoginSurface={terminalLoginSurface}
                  runTargetHostId={runTargetHostId}
                  onClosePicker={onClosePicker}
                  // The model list's refusal and the account row are separate
                  // reads: a row that now reads waiting withholds the sign-in.
                  onSignInProfile={
                    onSignInProfile === null ||
                    (browsedProfileRow !== null &&
                      profileSignInWithheld(browsedProfileRow))
                      ? null
                      : () => onSignInProfile(activeProfileId)
                  }
                  onChooseAccount={
                    showsProfileDropdown
                      ? () => profileDropdown.current?.open()
                      : null
                  }
                  onRetryModels={onRetryModels}
                />
              </div>
              {ultracodeFooter === null ? null : (
                <UltracodeFooterButton {...ultracodeFooter} />
              )}
              <HarnessModelPickerModelSettingsFooter
                reasoning={reasoningFooter}
                pickerOpen={reasoningPickerOpen}
                serviceTier={serviceTierFooter}
                maxMode={maxModeRequired === true}
              />
            </>
          ) : (
            content
          )}
        </div>
      </div>
    </>
  );
}

function pickerShowsProfileDropdown(input: {
  readonly hideAccountControls: boolean;
  readonly localPinLabel: string | null;
  readonly harnessId: ProviderId;
  readonly profiles: ReadonlyArray<ProviderProfile> | undefined;
  readonly removedProfiles: readonly RemovedProviderProfile[];
  readonly activeProfileId: string | null;
}): boolean {
  if (input.hideAccountControls) return false;
  return (
    input.localPinLabel !== null ||
    profileDropdownShown(
      guiHarnessIdToProviderId(input.harnessId),
      input.profiles,
      input.removedProfiles,
      input.activeProfileId,
    )
  );
}

/** The sign-in line of a provider with no account dropdown. */
function AmbientAuthLine(
  props: ComponentProps<typeof PickerProviderAuthLine> & {
    readonly hidden: boolean;
  },
) {
  const { hidden, ...line } = props;
  return hidden ? null : <PickerProviderAuthLine {...line} />;
}

/** The embedding footer's subtree, which the list key handling skips. */
const EMBEDDING_FOOTER_SELECTOR = "[data-picker-embedding-footer]";

function isInsideEmbeddingFooter(target: EventTarget): boolean {
  return (
    target instanceof Element &&
    target.closest(EMBEDDING_FOOTER_SELECTOR) !== null
  );
}

/** Radix owns keyboard input inside the Speed trigger and its portalled menu. */
function isInsideSpeedMenu(target: EventTarget): boolean {
  return (
    target instanceof Element &&
    target.closest("[data-picker-speed-menu], [data-picker-ultracode]") !== null
  );
}
