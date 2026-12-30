/**
 * The real Artifacts section of a task read through the index lane, with three
 * root specs, for suites that act on a row or a selection while the index's
 * standing moves. The suite mocks what `index-lane-session-rig` names.
 */
import { createElement, useLayoutEffect } from "react";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { vi } from "vitest";
import { entryOf } from "@traycer-clients/shared/epic-lanes/__testing__/epic-index-fixtures";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import { markTargetAnswer } from "@traycer/protocol/host-transport/remote/rpc-types";
import type {
  EpicIndexSummarizeSubtreesRequest,
  EpicIndexSummarizeSubtreesResponse,
} from "@traycer/protocol/host/epic/index-questions";
import { SnapshotLoadingProvider } from "@/components/epic-canvas/snapshots/snapshot-loading-context";
import { EpicLeftPanelLoneSection } from "@/components/epic-canvas/sidebar/epic-sidebar";
import type { HostRpcRegistry } from "@/lib/host";
import type { IndexLaneRig } from "@/lib/host/test-support/index-lane-session-rig";
import { useMaybeOpenEpicHandle } from "@/providers/use-open-epic-handle";
import { useEpicSidebarExpansionStore } from "@/stores/epics/epic-sidebar-expansion-store";
import { useLeftPanelStore } from "@/stores/epics/left-panel-store";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";
import { usePanelHeaderMenuStore } from "@/stores/epics/panel-header-menu-store";
import { usePanelHeaderSearchStore } from "@/stores/epics/panel-header-search-store";

export const NO_DESCENDANTS: Extract<
  EpicIndexSummarizeSubtreesResponse,
  { kind: "answer" }
>["descendantsByKind"] = {
  spec: 0,
  ticket: 0,
  story: 0,
  review: 0,
  html: 0,
  canvas: 0,
  file: 0,
};

const TITLES: Readonly<Record<string, string>> = {
  "a-1": "Spec one",
  "a-2": "Spec two",
  "a-3": "Spec three",
  "a-4": "Spec four",
};

export function rowEntry(id: string, createdAt: number) {
  return entryOf(id, { kind: "spec", title: TITLES[id], createdAt });
}

/**
 * The serving computer's summary of the picked rows as its index holds them
 * now: a row it no longer holds is not live.
 */
export function summaryOfRows(
  rig: IndexLaneRig,
  request: EpicIndexSummarizeSubtreesRequest,
  read: string,
  tickets: number,
): EpicIndexSummarizeSubtreesResponse {
  const picked = [...request.selection.include].sort();
  const live: string[] = [];
  const notLive: string[] = [];
  for (const id of picked) {
    const rows = rig.lane.entry(id) === undefined ? notLive : live;
    rows.push(id);
  }
  return {
    kind: "answer",
    subtrees: live.map((id) => ({
      artifactId: id,
      subtreeToken: `token-${read}-${id}`,
      selected: 1,
    })),
    notLive,
    selectedByKind: { ...NO_DESCENDANTS, spec: live.length },
    // A page with no subtree has no descendants.
    descendantsByKind: {
      ...NO_DESCENDANTS,
      ticket: live.length === 0 ? 0 : tickets,
    },
    nextCursor: null,
  };
}

export function resetArtifactsSectionStores(tabId: string): void {
  window.innerWidth = 1024;
  useLeftPanelStore.setState(useLeftPanelStore.getInitialState(), true);
  useEpicSidebarExpansionStore.setState(
    useEpicSidebarExpansionStore.getInitialState(),
    true,
  );
  usePanelHeaderMenuStore.setState(
    usePanelHeaderMenuStore.getInitialState(),
    true,
  );
  usePanelHeaderSearchStore.setState(
    usePanelHeaderSearchStore.getInitialState(),
    true,
  );
  useLeftPanelStore.getState().setActivePanelId(tabId, "artifacts");
}

function TaskProbe(props: {
  readonly onTask: (task: OpenEpicStoreHandle | null) => void;
}): null {
  const handle = useMaybeOpenEpicHandle();
  const { onTask } = props;
  useLayoutEffect(() => {
    onTask(handle);
  }, [handle, onTask]);
  return null;
}

/** `onTask` hears the task's own session handle. */
export function renderArtifactsSection(args: {
  readonly rig: IndexLaneRig;
  readonly epicId: string;
  readonly tabId: string;
  readonly onTask: (task: OpenEpicStoreHandle | null) => void;
}): void {
  render(
    createElement(SnapshotLoadingProvider, {
      value: { snapshotLoaded: true, snapshotFetchError: null },
      children: [
        createElement(TaskProbe, { key: "task", onTask: args.onTask }),
        createElement(EpicLeftPanelLoneSection, {
          key: "section",
          epicId: args.epicId,
          tabId: args.tabId,
          panelId: "artifacts",
        }),
      ],
    }),
    { wrapper: args.rig.Wrapper },
  );
}

/** Opens a row's "…" menu and presses one of its entries. */
export async function pickRowMenuItem(
  rowName: string,
  testId: string,
): Promise<void> {
  fireEvent.pointerDown(
    await screen.findByRole("button", {
      name: `Artifact actions for ${rowName}`,
    }),
    { button: 0 },
  );
  fireEvent.click(await screen.findByTestId(testId));
}

export function isDisabled(element: HTMLElement): boolean {
  return (
    (element instanceof HTMLButtonElement && element.disabled) ||
    element.getAttribute("aria-disabled") === "true" ||
    element.hasAttribute("data-disabled")
  );
}

export function loseStanding(rig: IndexLaneRig): void {
  act(() => rig.lane.setIndexConfirmed(false));
}

export function regainStanding(rig: IndexLaneRig): void {
  act(() => rig.lane.setIndexConfirmed(true));
}

export type RenameReply = "updated" | "refused" | "outcomeUnknown";

export interface RenameComputer {
  /** The params of every rename that reached the computer, in order. */
  readonly sent: readonly unknown[];
  /** Answers the oldest rename still waiting. */
  readonly reply: (reply: RenameReply) => void;
}

function renameError(code: "FORBIDDEN" | "E_IDEMPOTENCY_OUTCOME_UNKNOWN") {
  const error = new HostRpcError({
    code,
    message: "not renamed",
    requestId: "rename",
    method: "epic.renameArtifact",
    fatalDetails: null,
  });
  markTargetAnswer(error);
  return error;
}

/**
 * The fake computer's `epic.renameArtifact`: each request is held until the
 * test answers it. The first one replaces the computer's other handlers, so
 * ask it nothing else afterwards. Restored by `vi.restoreAllMocks`.
 */
export function holdRenames(): RenameComputer {
  const sent: unknown[] = [];
  const waiting: PromiseWithResolvers<{
    updated: boolean;
    committedSeq: null;
  }>[] = [];
  const request = Object.getOwnPropertyDescriptors(MockHostMessenger.prototype)
    .request.value;
  if (request === undefined)
    throw new Error("expected a messenger request method");
  vi.spyOn(MockHostMessenger.prototype, "request").mockImplementation(
    function (
      this: MockHostMessenger<HostRpcRegistry>,
      method,
      params,
      options,
    ) {
      if (method === "epic.renameArtifact") {
        const answer = Promise.withResolvers<{
          updated: boolean;
          committedSeq: null;
        }>();
        sent.push(params);
        waiting.push(answer);
        // The handler is looked up as the request is made.
        this.setHandlers({ "epic.renameArtifact": () => answer.promise });
      }
      return request.call(this, method, params, options);
    },
  );
  return {
    sent,
    reply: (reply) => {
      const answer = waiting.shift();
      if (answer === undefined) throw new Error("no rename is waiting");
      if (reply === "updated")
        answer.resolve({ updated: true, committedSeq: null });
      else if (reply === "refused") answer.reject(renameError("FORBIDDEN"));
      else answer.reject(renameError("E_IDEMPOTENCY_OUTCOME_UNKNOWN"));
    },
  };
}
