import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  ListPinnedTasksResponse,
  ListTaskLight,
} from "@traycer/protocol/host/epic/unary-schemas";
import { PinnedTabCloseBridge } from "@/components/layout/bridges/pinned-tab-close-bridge";
import {
  closeTabUnpinningLast,
  isPinnedTab,
} from "@/components/layout/dialogs/pinned-tab-close";
import { requestTabClose } from "@/components/layout/tabs/use-tab-close-command";
import { mine } from "@/components/layout/tabs/side-strip/__tests__/task-list-sections-world";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { useTabsStore } from "@/stores/tabs/store";

const hooks = vi.hoisted(() => ({
  data: undefined as ListPinnedTasksResponse | undefined,
  peerId: "peer-cloud" as string | null,
  pending: new Map<string, boolean>(),
  unpin: vi.fn(),
  poolConfigured: false,
}));

vi.mock("@/hooks/epic/use-epic-list-pinned-query", () => ({
  useEpicListPinned: () => ({ data: hooks.data }),
  useEpicListPinnedPeerId: () => hooks.peerId,
}));
vi.mock("@/hooks/epic/use-epic-set-pinned-mutation", () => ({
  usePendingSetPinnedChanges: () => hooks.pending,
}));
vi.mock("@/components/layout/tabs/side-strip/pinned-task-unpin", () => ({
  listTaskIdOf: (task: ListTaskLight) =>
    task.epic?.light?.id ?? task.phase?.light?.id ?? "",
  pinnedRowHostId: (isLocal: boolean, peerId: string | null) =>
    isLocal || hooks.poolConfigured ? peerId : null,
  useUnpinPinnedTask: () => hooks.unpin,
}));

function epicPin(
  epicId: string,
  home: "local" | "cloud" | undefined,
): ListTaskLight {
  const task = mine(epicId);
  return home === undefined ? task : { ...task, home };
}

function phasePin(id: string): ListTaskLight {
  return {
    phase: {
      light: {
        id,
        title: id,
        userQuery: "",
        phaseLength: 1,
        status: "active",
        createdAt: 0,
        updatedAt: 0,
        createdBy: "user",
        version: "1",
      },
      permission: null,
      repos: [],
      workspaces: [],
      roomInfo: null,
    },
  };
}

function pinnedData(...tasks: ListTaskLight[]): ListPinnedTasksResponse {
  return { version: "1", tasks };
}

function epicHeader(
  epicId: string,
  id: string | undefined,
  name: string | undefined,
) {
  const tabId = id ?? `tab-${epicId}`;
  const title = name ?? epicId;
  return {
    kind: "epic" as const,
    id: tabId,
    epicId,
    hostId: null,
    name: title,
    route: `/epics/${epicId}/${tabId}`,
    icon: null,
    canClose: true,
    canDuplicate: true,
    canOpenInNewWindow: true,
    appearance: null,
  };
}

describe("<PinnedTabCloseBridge />", () => {
  beforeEach(() => {
    useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
    useTabsStore.setState(useTabsStore.getInitialState(), true);
    hooks.data = undefined;
    hooks.peerId = "peer-cloud";
    hooks.pending.clear();
    hooks.poolConfigured = false;
    hooks.unpin.mockReset();
  });

  afterEach(() => {
    cleanup();
    useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
    useTabsStore.setState(useTabsStore.getInitialState(), true);
  });

  it("recognizes pinned epics and phases, but not absent or pending-unpin entries", () => {
    hooks.data = pinnedData(
      epicPin("epic-pin", undefined),
      phasePin("phase-pin"),
    );
    const view = render(<PinnedTabCloseBridge />);

    expect(isPinnedTab(epicHeader("epic-pin", undefined, undefined))).toBe(
      true,
    );
    expect(isPinnedTab(epicHeader("phase-pin", undefined, undefined))).toBe(
      true,
    );
    expect(isPinnedTab(epicHeader("missing", undefined, undefined))).toBe(
      false,
    );

    hooks.pending.set("epic-pin", false);
    view.rerender(<PinnedTabCloseBridge />);
    expect(isPinnedTab(epicHeader("epic-pin", undefined, undefined))).toBe(
      false,
    );
  });

  it("passes the serving peer for cloud pins and local pins", () => {
    hooks.data = pinnedData(
      epicPin("cloud-pin", "cloud"),
      epicPin("local-pin", "local"),
    );
    hooks.peerId = "pin-peer";
    render(<PinnedTabCloseBridge />);
    const cloudTabId = useEpicCanvasStore
      .getState()
      .openEpicTab("cloud-pin", "Cloud title");
    const localTabId = useEpicCanvasStore
      .getState()
      .openEpicTab("local-pin", "Local title");
    useTabsStore.getState().ensurePresent({ kind: "epic", id: cloudTabId });
    useTabsStore.getState().ensurePresent({ kind: "epic", id: localTabId });
    act(() => {
      closeTabUnpinningLast(
        epicHeader("cloud-pin", cloudTabId, "Cloud title"),
        requestTabClose,
      );
      closeTabUnpinningLast(
        epicHeader("local-pin", localTabId, "Local title"),
        requestTabClose,
      );
    });

    expect(hooks.unpin).toHaveBeenNthCalledWith(1, {
      epicId: "cloud-pin",
      title: "Cloud title",
      isLocalHome: false,
      dispatchHostId: null,
    });
    expect(hooks.unpin).toHaveBeenNthCalledWith(2, {
      epicId: "local-pin",
      title: "Local title",
      isLocalHome: true,
      dispatchHostId: "pin-peer",
    });
  });

  it("re-registers when pin data changes and unregisters on unmount", () => {
    hooks.data = pinnedData(epicPin("first", undefined));
    const view = render(<PinnedTabCloseBridge />);
    expect(isPinnedTab(epicHeader("first", undefined, undefined))).toBe(true);

    hooks.data = pinnedData(epicPin("second", undefined));
    view.rerender(<PinnedTabCloseBridge />);
    expect(isPinnedTab(epicHeader("first", undefined, undefined))).toBe(false);
    expect(isPinnedTab(epicHeader("second", undefined, undefined))).toBe(true);

    view.unmount();
    expect(isPinnedTab(epicHeader("second", undefined, undefined))).toBe(false);
  });
});
