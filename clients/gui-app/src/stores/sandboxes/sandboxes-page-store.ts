import { create } from "zustand";
import { shallow } from "zustand/shallow";
import { useShallow } from "zustand/react/shallow";
import type {
  SandboxOs,
  SandboxSummary,
} from "@traycer/protocol/host/sandbox-control";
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
export function sandboxSetupBuildAnchor(os: SandboxOs): string {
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
  /** The rows ticked, on any page. */
  readonly selectedIds: ReadonlySet<string>;
}

const FIRST_VIEW: SandboxesPageView = {
  tab: "list",
  filter: SANDBOX_ROW_FILTER_NONE,
  page: 1,
  selectedIds: new Set(),
};

interface SandboxesPageStore {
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
   * The refused actions the rows have dropped, by mutation id, so that none
   * returns to its row while the mutation cache keeps it.
   */
  readonly droppedActions: ReadonlySet<number>;
}

const INITIAL: SandboxesPageStore = {
  requestedConfiguration: null,
  requestedAct: 0,
  views: new Map(),
  droppedActions: new Set(),
};

export const useSandboxesPageStore = create<SandboxesPageStore>(() => INITIAL);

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
 * A new segment, filter or search starts at the first page. Picking what is
 * already picked is no change: the page and the rows held on it stay.
 */
export function filterSandboxesList(
  configurationKey: string,
  filter: SandboxRowFilter,
): void {
  const { views } = useSandboxesPageStore.getState();
  if (shallow((views.get(configurationKey) ?? FIRST_VIEW).filter, filter)) {
    return;
  }
  changeView(configurationKey, () => ({ filter, page: 1 }));
}

export function selectSandboxesListPage(
  configurationKey: string,
  page: number,
): void {
  changeView(configurationKey, () => ({ page }));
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
