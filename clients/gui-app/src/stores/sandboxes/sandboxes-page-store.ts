import type { MacSetupSheetRequest } from "@/hooks/sandbox-setup/open-mac-setup-task";
import { create } from "zustand";
import { shallow } from "zustand/shallow";
import { useShallow } from "zustand/react/shallow";
import type { SandboxSummary } from "@traycer/protocol/host/sandbox-control";
import type { SandboxSetupOs } from "@/components/sandbox-setup/sandbox-setup-account";
import type { SandboxCreateBelongsTo } from "@/components/hosts/sandbox-create-model";
import {
  SANDBOX_ROW_FILTER_NONE,
  type SandboxRowFilter,
} from "@/lib/sandboxes/sandbox-row-lines";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";

/** A configuration the Sandboxes page is opened on: Personal, or one team. */
export type SandboxesPageConfigurationId = SandboxCreateBelongsTo;

export type SandboxesPageRequest =
  | SandboxesPageConfigurationId
  /** The configuration's list opened with an explicit row filter applied. */
  | {
      readonly kind: "filter";
      readonly configuration: SandboxesPageConfigurationId;
      readonly filter: SandboxRowFilter;
    }
  /** The environment's setup, scrolled to `anchor` in it. */
  | {
      readonly kind: "setup";
      readonly environmentId: string;
      readonly anchor: string;
    }
  | {
      readonly kind: "sandbox";
      readonly summary: Pick<
        SandboxSummary,
        "id" | "environmentId" | "createdBy"
      >;
    };

/** The newest build of `os` in a setup's Builds. */
export function sandboxSetupBuildAnchor(os: SandboxSetupOs): string {
  return `sandbox-setup-build-${os}`;
}

const SANDBOX_SETUP_REVIEW_ANCHOR = "sandbox-setup-review-";

/** The row of a version waiting to be saved. Revealing it opens its review. */
export function sandboxSetupReviewAnchor(versionId: string): string {
  return `${SANDBOX_SETUP_REVIEW_ANCHOR}${versionId}`;
}

export function isSandboxSetupReviewAnchor(anchor: string): boolean {
  return anchor.startsWith(SANDBOX_SETUP_REVIEW_ANCHOR);
}

export function sandboxSettingsRowAnchor(sandboxId: string): string {
  return `sandbox-row-${sandboxId}`;
}

export type SandboxesTab = "list" | "setup" | "defaults";

/** Where the person left one configuration's page. */
interface SandboxesPageView {
  readonly tab: SandboxesTab;
  readonly filter: SandboxRowFilter;
  /** The list's page, from 1. */
  readonly page: number;
  /** The sandbox whose row is folded out, one at a time. */
  readonly openRow: string | null;
  /** The rows ticked, on any page. */
  readonly selectedIds: ReadonlySet<string>;
}

const FIRST_VIEW: SandboxesPageView = {
  tab: "list",
  filter: SANDBOX_ROW_FILTER_NONE,
  page: 1,
  openRow: null,
  selectedIds: new Set(),
};

interface SandboxesPageStore {
  /** A Mac sheet opened from Setup. Dismissing it leaves the editor mounted. */
  readonly macSetupSheet: MacSetupSheetRequest | null;
  /**
   * What the caller opened Settings for, until the
   * Environment group's pick can follow it.
   */
  readonly requestedConfiguration: SandboxesPageRequest | null;
  /**
   * The pick store's act that opened the page on it (`startFollow`): the
   * pick moves only while no later act has happened.
   */
  readonly requestedAct: number;
  /** By configuration, for this session only. */
  readonly views: ReadonlyMap<string, SandboxesPageView>;
  /**
   * The refused actions, by record, whose Add credits the person has pressed.
   * For this session only.
   */
  readonly creditsPressedFor: ReadonlySet<number>;
  /** A row's page on Settings › Hosts was opened, and the list not shown since. */
  readonly rowPageOpened: boolean;
  /**
   * The refused actions the rows have dropped, by mutation id, so that none
   * returns to its row while the mutation cache keeps it.
   */
  readonly droppedActions: ReadonlySet<number>;
}

const INITIAL: SandboxesPageStore = {
  macSetupSheet: null,
  requestedConfiguration: null,
  requestedAct: 0,
  views: new Map(),
  creditsPressedFor: new Set(),
  rowPageOpened: false,
  droppedActions: new Set(),
};

export const useSandboxesPageStore = create<SandboxesPageStore>(() => INITIAL);

/** The shape sheet owns confirmation, payment and continuing to the draft. */
export function requestMacSetupSheet(request: MacSetupSheetRequest) {
  useSandboxesPageStore.setState({ macSetupSheet: request });
}
export function dismissMacSetupSheet(request: MacSetupSheetRequest) {
  if (useSandboxesPageStore.getState().macSetupSheet === request)
    useSandboxesPageStore.setState({ macSetupSheet: null });
}

/** Nothing requested, kept or dropped: the account changed. */
export function resetSandboxesPage(): void {
  useSandboxesPageStore.setState(INITIAL);
}

/**
 * Opens the page on a configuration or sandbox. The page resolves and follows
 * the request unless the person picks something else first.
 */
export function requestSandboxesPageConfiguration(
  request: SandboxesPageRequest,
): void {
  useSandboxesPageStore.setState({
    requestedConfiguration: request,
    requestedAct: useSettingsEnvironmentPickStore.getState().startFollow(),
  });
}

export function clearRequestedSandboxesConfiguration(): void {
  useSandboxesPageStore.setState({ requestedConfiguration: null });
}

/** Which of `actions` their row has dropped. */
export function useDroppedSandboxActions(
  actions: readonly number[],
): readonly number[] {
  return useSandboxesPageStore(
    useShallow(({ droppedActions }) =>
      actions.filter((action) => droppedActions.has(action)),
    ),
  );
}

/** `recorded` is every action the cache still keeps: the others are forgotten. */
export function dropSandboxActions(
  actions: readonly number[],
  recorded: ReadonlySet<number>,
): void {
  useSandboxesPageStore.setState(({ droppedActions }) => ({
    droppedActions: new Set([
      ...[...droppedActions].filter((action) => recorded.has(action)),
      ...actions,
    ]),
  }));
}

export function useSandboxesPageView(
  configurationKey: string,
): SandboxesPageView {
  return useSandboxesPageStore(
    (state) => state.views.get(configurationKey) ?? FIRST_VIEW,
  );
}

function changeView(
  configurationKey: string,
  change: (view: SandboxesPageView) => Partial<SandboxesPageView>,
): void {
  useSandboxesPageStore.setState(({ views }) => {
    const view = views.get(configurationKey) ?? FIRST_VIEW;
    return {
      views: new Map(views).set(configurationKey, { ...view, ...change(view) }),
    };
  });
}

export function selectSandboxesTab(
  configurationKey: string,
  tab: SandboxesTab,
): void {
  changeView(configurationKey, () => ({ tab }));
}

/**
 * A new segment, filter or search starts at the first page with no row open.
 * Picking what is already picked is no change: the page and the rows held on
 * it stay.
 */
export function filterSandboxesList(
  configurationKey: string,
  filter: SandboxRowFilter,
): void {
  const { views } = useSandboxesPageStore.getState();
  if (shallow((views.get(configurationKey) ?? FIRST_VIEW).filter, filter)) {
    return;
  }
  changeView(configurationKey, () => ({ filter, page: 1, openRow: null }));
}

/** Another page closes the open row; the page already shown changes nothing. */
export function selectSandboxesListPage(
  configurationKey: string,
  page: number,
): void {
  changeView(configurationKey, (view) => ({
    page,
    openRow: view.page === page ? view.openRow : null,
  }));
}

/** Folds a row out, which closes any other, or back in. */
export function toggleSandboxesListRow(
  configurationKey: string,
  sandboxId: string,
): void {
  changeView(configurationKey, ({ openRow }) => ({
    openRow: openRow === sandboxId ? null : sandboxId,
  }));
}

/** The person went to add credits for one refused action. */
export function noteSandboxCreditsPressed(record: number): void {
  useSandboxesPageStore.setState(({ creditsPressedFor }) => ({
    creditsPressedFor: new Set(creditsPressedFor).add(record),
  }));
}

/** Settings › Hosts shows the page a row of the list opened. */
export function noteSandboxRowPageOpened(): void {
  useSandboxesPageStore.setState({ rowPageOpened: true });
}

/** Whether the list is shown for the first time since a row's page was opened. */
export function takeSandboxRowPageOpened(): boolean {
  const { rowPageOpened } = useSandboxesPageStore.getState();
  if (rowPageOpened) useSandboxesPageStore.setState({ rowPageOpened: false });
  return rowPageOpened;
}

/** Goes to a row's page with that row folded out. */
export function openSandboxesListRow(
  configurationKey: string,
  sandboxId: string,
  page: number,
): void {
  changeView(configurationKey, () => ({ page, openRow: sandboxId }));
}

/** The list now ends at `lastPage`: a page past it is given up for good. */
export function clampSandboxesListPage(
  configurationKey: string,
  lastPage: number,
): void {
  changeView(configurationKey, (view) => ({
    page: Math.min(view.page, lastPage),
  }));
}

/** `update` returns the set it was given where nothing changes. */
export function selectSandboxes(
  configurationKey: string,
  update: (selectedIds: ReadonlySet<string>) => ReadonlySet<string>,
): void {
  const { views } = useSandboxesPageStore.getState();
  const { selectedIds } = views.get(configurationKey) ?? FIRST_VIEW;
  const next = update(selectedIds);
  if (next !== selectedIds)
    changeView(configurationKey, () => ({ selectedIds: next }));
}
