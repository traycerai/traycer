import {
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactElement,
} from "react";
import type { VirtuosoHandle } from "react-virtuoso";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { GuiHarnessId } from "@traycer/protocol/host/index";
import type { TierCandidate } from "@traycer/protocol/host/fallback-policy";
import type { GuiAgentModelOption } from "@traycer/protocol/host/agent/gui/unary-schemas";
import type { ReasoningFooterConfig } from "@/components/home/pickers/harness-model-picker-footers";
import type { HarnessModelRow } from "@/components/home/data/harness-model-search";
import { handleHarnessModelPickerKeyDown } from "@/components/home/pickers/harness-model-picker-keyboard";
import { HarnessModelPickerPanel } from "@/components/home/pickers/harness-model-picker-panel";
import {
  PickerPopover,
  PickerPopoverAnchor,
  PickerPopoverTrigger,
} from "@/components/home/pickers/picker-popover";
import {
  RoutingPatternTab,
  type PatternDraft,
} from "@/components/settings/model-routing/routing-pattern-tab";
import {
  examplePattern,
  isModelPattern,
} from "@/components/settings/model-routing/routing-pattern";
import { useProviderModels } from "@/components/settings/model-routing/use-provider-models";
import { useRoutingPickerRows } from "@/components/settings/model-routing/use-routing-picker-rows";
import { useRoutingPickerProviders } from "@/components/settings/model-routing/use-routing-picker-providers";
import { offeredEffort } from "@/components/settings/model-routing/routing-catalogs";
import { sameCandidate } from "@/components/settings/model-routing/routing-draft";
import { MutedAgentSpinner } from "@/components/ui/agent-spinning-dots";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useCoarsePointer } from "@/hooks/ui/use-coarse-pointer";
import { useIsMobileViewport } from "@/hooks/ui/use-mobile-viewport";
import type { HostRpcRegistry } from "@/lib/host";
import { useProvidersFocusStore } from "@/stores/settings/providers-focus-store";
import { useSystemTabModalActions } from "@/stores/tabs/use-system-tab-modal";

export interface RoutingModelPickerProps {
  /** The answering computer; null when none is online. */
  readonly client: HostClient<HostRpcRegistry> | null;
  readonly trigger: ReactElement;
  /** Add and Change offer both tabs; Test a model offers one model only. */
  readonly tabs: "model-and-pattern" | "model-only";
  readonly value: TierCandidate | null;
  /**
   * `replaces` is the row as this opening left it: what it opened on, then what
   * it last committed; `null` while Add has committed nothing. The caller
   * changes a row only if it still reads so.
   */
  readonly onCommit: (
    candidate: TierCandidate,
    replaces: TierCandidate | null,
  ) => void;
}

type PickerTab = "model" | "pattern";

export function RoutingModelPicker(props: RoutingModelPickerProps) {
  const [open, setOpen] = useState(false);
  const { trigger, anchor, place } = usePlaceAtOpen();
  return (
    <PickerPopover
      open={open}
      onOpenChange={(next) => {
        if (next) place();
        setOpen(next);
      }}
    >
      <PickerPopoverTrigger asChild ref={trigger}>
        {props.trigger}
      </PickerPopoverTrigger>
      {anchor === null ? null : <PickerPopoverAnchor virtualRef={anchor} />}
      {/* Mounted only while open, so nothing is read or polled when closed
          and each opening starts from the row's own value. */}
      {open ? (
        <RoutingModelPickerPanel {...props} onClose={() => setOpen(false)} />
      ) : null}
    </PickerPopover>
  );
}

/**
 * Holds the popover where its trigger was when it opened: a pick can add a row
 * above the trigger, and the list being picked from must not move with it.
 */
function usePlaceAtOpen() {
  const trigger = useRef<HTMLButtonElement | null>(null);
  const [opened, setOpened] = useState<DOMRect | null>(null);
  const anchor = useMemo(
    () =>
      opened === null
        ? null
        : { current: { getBoundingClientRect: () => opened } },
    [opened],
  );
  const place = (): void => {
    if (trigger.current === null) return;
    setOpened(trigger.current.getBoundingClientRect());
  };
  return { trigger, anchor, place };
}

const NO_PROFILE_IDS: ReadonlyMap<GuiHarnessId, string | null> = new Map();
const NO_REMOVED_PROFILES: ReadonlyMap<GuiHarnessId, never> = new Map<
  GuiHarnessId,
  never
>();
const NO_PROFILES: ReadonlyArray<never> = [];

function RoutingModelPickerPanel(
  props: RoutingModelPickerProps & { readonly onClose: () => void },
) {
  const { client, tabs, value, onCommit, onClose } = props;
  const { draft, commit, commitEffort } = useOpeningCommits(value, onCommit);
  const { tab, setTab, patternDraft, setPatternDraft } = usePickerTabs(
    value,
    tabs,
  );
  const [browsed, setBrowsed] = useState<GuiHarnessId | null>(null);
  const [query, setQuery] = useState("");
  const [activeRowId, setActiveRowId] = useState("");
  const [hoveredRowId, setHoveredRowId] = useState("");
  const inputRef = useRef<HTMLInputElement | null>(null);
  const listRef = useRef<VirtuosoHandle | null>(null);
  const idPrefix = useId();
  const listboxId = `${idPrefix}-models`;

  const providers = useRoutingPickerProviders(
    client,
    browsed ?? draft?.harnessId ?? null,
  );
  const harnessId = providers.activeHarnessId;
  const list = useProviderModels(
    client,
    harnessId,
    providers.activeHarness?.available === true,
  );
  const rows = useRoutingPickerRows({
    harness: providers.activeHarness,
    list,
    draft,
    query,
    activeRowId,
    hiddenModelProviders: providers.hiddenModelProviders,
  });
  const { activeProvider, visibleRows, activeRow, selectedRowId, pickedModel } =
    rows;
  const trimmedQuery = query.trim();
  const providerLabel = activeProvider?.label ?? "";
  const cursorRowId = activeRow?.id ?? "";
  const selectRow = (row: HarnessModelRow): void => {
    setActiveRowId(row.id);
    if (row.id === selectedRowId) return;
    commit({
      harnessId,
      modelFamily: row.value,
      reasoningEffort: row.model.defaultReasoningEffort,
    });
  };

  const coarsePointer = useCoarsePointer();
  // The tabs are the first things Radix would focus; typing belongs in the
  // field under them. A touch pointer would get a keyboard over the list.
  useEffect(() => {
    if (coarsePointer) return;
    const timer = window.setTimeout(() => inputRef.current?.focus(), 0);
    return () => window.clearTimeout(timer);
  }, [coarsePointer, tab]);

  const openProviderSettings = useOpenRoutingProviderSettings(
    harnessId,
    providers.hostId,
    onClose,
  );
  const offlineLabel = client === null ? "No computer is online" : null;

  return (
    <HarnessModelPickerPanel
      align="start"
      hideAccountControls
      header={
        <RoutingPickerHeader
          tabs={tabs}
          tab={tab}
          onTabChange={setTab}
          example={examplePattern(harnessId)}
        />
      }
      content={
        tab === "model" ? undefined : (
          <RoutingPatternTab
            inputRef={inputRef}
            patternDraft={patternDraft}
            onPatternDraftChange={setPatternDraft}
            harnessId={harnessId}
            providerLabel={providerLabel}
            models={list.models}
            rows={rows.allRows}
            listComplete={rows.listComplete}
            current={draft}
            onUse={(candidate) => {
              commit(candidate);
              onClose();
            }}
          />
        )
      }
      // Always a node: the panel's tree changes shape when a footer appears,
      // which would remount the field being typed in.
      footer={<AccountsPending count={list.accountsPending} />}
      sandboxPicker={null}
      closeFocusesComposer={false}
      trimmedQuery={tab === "model" ? trimmedQuery : ""}
      onKeyDown={(event) => {
        if (tab !== "model") return;
        handleHarnessModelPickerKeyDown(event, {
          visibleRows,
          effectiveActiveRowId: cursorRowId,
          activeRow,
          trimmedQuery,
          listRef,
          onActiveRowId: setActiveRowId,
          onSelectRow: selectRow,
          onQueryChange: setQuery,
          onClose,
        });
      }}
      hasQuery={trimmedQuery !== ""}
      listboxId={listboxId}
      idPrefix={idPrefix}
      inputRef={inputRef}
      query={query}
      onQueryChange={setQuery}
      activeProviderLabel={providerLabel}
      activeDescendant={rowElementId(idPrefix, activeRow)}
      catalogHarnesses={providers.harnesses}
      fallbackHarnesses={providers.harnesses}
      profilesByHarnessId={providers.profilesByHarnessId}
      removedProfilesByHarnessId={NO_REMOVED_PROFILES}
      resolvedActiveProviderId={harnessId}
      activeProfileId={null}
      activeProfileIdByHarnessId={NO_PROFILE_IDS}
      activeProviderProfiles={NO_PROFILES}
      profileEnablementPending={() => false}
      activeProviderState={null}
      degradedHarnessIds={providers.signedOutLocally}
      preparingByHarnessId={providers.preparingByHarnessId}
      catalogHarnessesLoading={providers.loading}
      onEntryChange={(next) => {
        setBrowsed(next);
        setQuery("");
        setActiveRowId("");
      }}
      onRetryPack={() => undefined}
      onProfileChange={() => undefined}
      onRefreshCatalog={async () => {
        await providers.refresh();
        list.refresh();
      }}
      hostUnavailableLabel={offlineLabel}
      refreshDisabledReason={offlineLabel ?? undefined}
      onOpenProviderSettings={openProviderSettings}
      onOpenHostUpdates={onClose}
      onClosePicker={onClose}
      onSignInProfile={null}
      onRetryModels={list.error === null ? null : list.refresh}
      listRef={listRef}
      listKey={`${harnessId}:${trimmedQuery}`}
      visibleRows={visibleRows}
      hiddenModelProviders={providers.hiddenModelProviders}
      selectedRowId={selectedRowId}
      effectiveActiveRowId={cursorRowId}
      hoveredRowId={hoveredRowId}
      initialTopMostItemIndex={{
        index: Math.max(0, visibleRows.indexOf(activeRow ?? visibleRows[0])),
        align: "center",
        behavior: "auto",
      }}
      catalogHarnessesError={providers.failed}
      activeProvider={activeProvider}
      onHoverRow={setHoveredRowId}
      onActiveRow={setActiveRowId}
      onSelectRow={selectRow}
      reasoningFooter={effortFooter(draft, pickedModel, commitEffort)}
      ultracodeFooter={null}
      reasoningPickerOpen
      serviceTierFooter={null}
      createProfileHostId={null}
      runTargetHostId={providers.hostId}
      terminalLoginSurface={null}
      createProfileDisabled
      createProfileDisabledReason={undefined}
      profileAdmission={null}
    />
  );
}

/**
 * The row as this opening has left it, and the ways to change it. What it last
 * committed is set as it commits, so two changes before a render build on each
 * other.
 */
function useOpeningCommits(
  value: TierCandidate | null,
  onCommit: RoutingModelPickerProps["onCommit"],
) {
  const [draft, setDraft] = useState(value);
  const [seen, setSeen] = useState(value);
  if (seen !== value) {
    setSeen(value);
    // A failed save, or another window, moved the row from under this opening.
    if (value !== null && !sameCandidate(value, draft)) setDraft(value);
  }
  const left = useRef(value);
  useLayoutEffect(() => {
    left.current = draft;
  }, [draft]);
  const commit = (candidate: TierCandidate): void => {
    const replaces = left.current;
    left.current = candidate;
    setDraft(candidate);
    onCommit(candidate, replaces);
  };
  const commitEffort = (reasoningEffort: string): void => {
    if (left.current !== null) commit({ ...left.current, reasoningEffort });
  };
  return { draft, commit, commitEffort };
}

/**
 * The open tab, and what is typed in the Pattern tab. A row that holds a
 * pattern opens on the tab that edits it.
 */
function usePickerTabs(
  value: TierCandidate | null,
  tabs: RoutingModelPickerProps["tabs"],
) {
  const stored =
    value !== null && isModelPattern(value.modelFamily)
      ? value.modelFamily
      : null;
  const [tab, setTab] = useState<PickerTab>(
    stored === null || tabs === "model-only" ? "model" : "pattern",
  );
  const [patternDraft, setPatternDraft] = useState<PatternDraft>({
    text: stored ?? "",
    effort: null,
  });
  return { tab, setTab, patternDraft, setPatternDraft };
}

/** The id the list gives `row`'s element, for the search field's cursor. */
function rowElementId(
  idPrefix: string,
  row: HarnessModelRow | null,
): string | undefined {
  if (row === null) return undefined;
  return `${idPrefix}-row-${row.id.replace(/[^a-zA-Z0-9_-]/g, "_")}`;
}

/** The effort slider of the draft's model; a level moved to is saved at once. */
function effortFooter(
  draft: TierCandidate | null,
  model: GuiAgentModelOption | null,
  commitEffort: (reasoningEffort: string) => void,
): ReasoningFooterConfig | null {
  if (draft === null || model === null) return null;
  return {
    value: offeredEffort(draft.reasoningEffort, model) ?? "",
    options: model.supportedReasoningEfforts,
    disabled: false,
    onChange: commitEffort,
  };
}

/** Settings ▸ Providers, on the answering computer's provider. */
function useOpenRoutingProviderSettings(
  harnessId: GuiHarnessId,
  hostId: string | null,
  onClose: () => void,
): (focusTab: string) => void {
  const { openSettings } = useSystemTabModalActions();
  return (focusTab) => {
    onClose();
    const focus = useProvidersFocusStore.getState();
    if (focusTab === "general") focus.setFocusHarnessId(harnessId);
    else
      focus.setProfileFocus({
        harnessId,
        hostId,
        profileId: "ambient",
        startSignIn: false,
      });
    focus.setFocusTab(focusTab);
    openSettings({
      section: "providers",
      resetToGeneral: false,
      tab: null,
      draft: null,
      hostId: focusTab === "general" ? hostId : null,
    });
  };
}

function RoutingPickerHeader(props: {
  readonly tabs: RoutingModelPickerProps["tabs"];
  readonly tab: PickerTab;
  readonly onTabChange: (tab: PickerTab) => void;
  readonly example: string;
}) {
  const { tabs, tab, onTabChange, example } = props;
  // A phone's sheet already has the heading.
  const sheet = useIsMobileViewport();
  return (
    <div className="flex shrink-0 flex-col gap-2 px-2 pt-2">
      {sheet ? null : <h2 className="px-1 text-ui-sm font-medium">Model</h2>}
      {tabs === "model-only" ? null : (
        <Tabs
          value={tab}
          // Arrowing along the tabs must not move focus to the field below.
          activationMode="manual"
          onValueChange={(next) =>
            onTabChange(next === "pattern" ? "pattern" : "model")
          }
        >
          <TabsList>
            <TabsTrigger value="model">One model</TabsTrigger>
            <TabsTrigger value="pattern">
              {/* One run of text: the trigger spaces its children apart. */}
              <span>
                Pattern
                {tab === "model" ? (
                  <>
                    , like <code>{example}</code>
                  </>
                ) : null}
              </span>
            </TabsTrigger>
          </TabsList>
        </Tabs>
      )}
    </div>
  );
}

function AccountsPending(props: { readonly count: number }) {
  if (props.count === 0) return null;
  return (
    <p
      role="status"
      className="flex items-center gap-2 border-t px-3 py-1.5 text-ui-xs text-muted-foreground"
    >
      <MutedAgentSpinner />
      {props.count === 1
        ? "Checking 1 more account"
        : `Checking ${props.count} more accounts`}
    </p>
  );
}
