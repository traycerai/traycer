/**
 * The canvas and a gated list over a real store while the task loads again:
 * what is on screen keeps its DOM nodes, and only a task never shown before
 * draws a skeleton.
 */
import { useMemo, type ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SplitPaneComponentProps } from "@/components/epic-canvas/canvas/split-container";
import {
  SnapshotGate,
  SnapshotLoadingProvider,
} from "@/components/epic-canvas/snapshots/snapshot-loading-context";
import {
  useEpicSnapshotFetchError,
  useEpicSnapshotLoaded,
} from "@/lib/epic-selectors";
import { EpicSessionContext } from "@/lib/registries/epic-session-registry";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import {
  pane,
  SPEC_A,
} from "@/stores/epics/canvas/__tests__/canvas-test-fixtures";
import type { LaneServedSession } from "@/stores/epics/open-epic/test-support/lane-session-fixture";
import {
  createLaneSessionDriver,
  laneTask,
} from "@/stores/epics/open-epic/test-support/lane-session-fixture";
import { absentLaneUnaries } from "@/stores/epics/open-epic/test-support/absent-lane-unaries";
import { openStoreForTest } from "@/stores/epics/open-epic/test-support/open-store-for-test";
import {
  announceAuthorityEpoch,
  openServedSession,
  reloadSpec,
  replaceRows,
  settleSession,
} from "@/stores/epics/open-epic/test-support/task-reload-rig";

// The canvas's modules extend dnd-kit's sensors when they load, so the
// module keeps its real exports and only the hooks are replaced.
vi.mock("@dnd-kit/core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@dnd-kit/core")>()),
  useDroppable: () => ({ setNodeRef: () => undefined }),
}));

// Reads the task's sandbox through a host runtime this harness doesn't mount.
vi.mock("@/components/sandboxes/rested-task-message-line", () => ({
  RestedTaskMessageLine: () => null,
}));

// The tile itself: a control whose node and typed value a remount would lose.
vi.mock("@/components/epic-canvas/canvas/tab-group-view", () => ({
  TabGroupView: (props: { readonly pane: SplitPaneComponentProps["pane"] }) => (
    <input aria-label={`tile ${props.pane.id}`} />
  ),
}));

import { TileCanvas } from "@/components/epic-canvas/canvas/tile-canvas";

const EPIC_ID = "epic-canvas-reload";
const TAB_ID = "tab-canvas-reload";
const ROWS = [reloadSpec(SPEC_A.id, SPEC_A.name)];

/** The snapshot state the epic shell and the sidebar hand their subtrees. */
function SnapshotScope(props: { readonly children: ReactNode }) {
  const snapshotLoaded = useEpicSnapshotLoaded();
  const snapshotFetchError = useEpicSnapshotFetchError();
  const value = useMemo(
    () => ({ snapshotLoaded, snapshotFetchError }),
    [snapshotLoaded, snapshotFetchError],
  );
  return (
    <SnapshotLoadingProvider value={value}>
      {props.children}
    </SnapshotLoadingProvider>
  );
}

function renderTask(session: LaneServedSession): void {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <EpicSessionContext value={session.handle}>
        <SnapshotScope>
          <TileCanvas epicId={EPIC_ID} tabId={TAB_ID} />
          <SnapshotGate skeleton={<div data-testid="list-skeleton" />}>
            <input aria-label="list row" />
          </SnapshotGate>
        </SnapshotScope>
      </EpicSessionContext>
    </QueryClientProvider>,
  );
}

/** The two controls on screen, and proof that no skeleton is. */
function drawn(): readonly HTMLElement[] {
  expect(screen.queryByTestId("canvas-skeleton")).toBeNull();
  expect(screen.queryByTestId("list-skeleton")).toBeNull();
  return [
    screen.getByRole("textbox", { name: "tile p-root" }),
    screen.getByRole("textbox", { name: "list row" }),
  ];
}

function expectSkeletons(): void {
  expect(screen.getByTestId("canvas-skeleton")).toBeTruthy();
  expect(screen.getByTestId("list-skeleton")).toBeTruthy();
  expect(screen.queryByRole("textbox")).toBeNull();
}

let opened: LaneServedSession | null = null;

beforeEach(() => {
  useEpicCanvasStore
    .getState()
    .seedEpic(EPIC_ID, { tabId: TAB_ID, name: "Reload" }, []);
  useEpicCanvasStore.setState((state) => ({
    canvasByTabId: {
      ...state.canvasByTabId,
      [TAB_ID]: {
        root: pane("p-root", [SPEC_A.instanceId]),
        activePaneId: "p-root",
        tilesByInstanceId: { [SPEC_A.instanceId]: SPEC_A },
        sizesByGroupId: {},
      },
    },
  }));
});

afterEach(() => {
  cleanup();
  opened?.handle.dispose();
  opened = null;
});

async function renderShownTask(): Promise<LaneServedSession> {
  const session = await openServedSession(EPIC_ID, ROWS);
  opened = session;
  renderTask(session);
  return session;
}

async function deliver(
  session: LaneServedSession,
  frame: () => void,
): Promise<void> {
  await act(async () => {
    frame();
    await settleSession(session);
  });
}

describe("what is on screen while a task loads again", () => {
  it("stays mounted through a new authority epoch", async () => {
    const session = await renderShownTask();
    const before = drawn();

    await deliver(session, () => {
      announceAuthorityEpoch(session, "epoch-2", "editor");
    });
    expect(session.handle.store.getState().snapshotLoaded).toBe(false);
    drawn().forEach((node, index) => expect(node).toBe(before[index]));

    await deliver(session, () => {
      replaceRows(session, {
        authorityEpoch: "epoch-2",
        basis: "authorityEpochChanged",
        rows: ROWS,
      });
    });
    expect(session.handle.store.getState().snapshotLoaded).toBe(true);
    drawn().forEach((node, index) => expect(node).toBe(before[index]));
  });

  it("stays mounted through resumeTooOld", async () => {
    const session = await renderShownTask();
    const before = drawn();

    await deliver(session, () => {
      replaceRows(session, {
        authorityEpoch: "epoch-1",
        basis: "resumeTooOld",
        rows: ROWS,
      });
    });

    drawn().forEach((node, index) => expect(node).toBe(before[index]));
  });

  it("is a skeleton for a task never shown, until its first records", async () => {
    const lanes = createLaneSessionDriver({
      unaries: absentLaneUnaries(),
      onLanesOpened: null,
    });
    const session = {
      lanes,
      handle: openStoreForTest({
        epicId: EPIC_ID,
        userId: null,
        factories: lanes.factories,
        writeCommand: null,
      }),
    };
    opened = session;
    renderTask(session);
    expectSkeletons();

    await deliver(session, () => {
      lanes.statusCallbacks().onConnectionStatus("open", null, null, null);
      lanes.stateCallbacks().onConnectionStatus("open", null, null, null);
      announceAuthorityEpoch(session, "epoch-1", "editor");
    });
    await deliver(session, () => {
      announceAuthorityEpoch(session, "epoch-2", "editor");
    });
    expectSkeletons();

    await deliver(session, () => {
      lanes.serve(
        laneTask({ authorityEpoch: "epoch-2", artifactRecords: ROWS }),
      );
    });
    drawn();
  });
});
