import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import {
  EPIC_INDEX_MAX_LEVELS,
  type EpicIndexPosition,
} from "@traycer/protocol/host/epic/index-subscribe";
import { FakeEpicIndexLane } from "@traycer-clients/shared/epic-lanes/__testing__/fake-epic-index-lane";
import {
  entryOf,
  indexStreamClientFactory,
  SORT_BY_NAME,
} from "@traycer-clients/shared/epic-lanes/__testing__/epic-index-fixtures";
import { createArtifactIndexSession } from "@/stores/epics/artifact-index/artifact-index-stream-session";
import {
  layoutArtifactIndexTree,
  artifactIndexTreeRowAt,
  TASK_ROOT,
} from "@/stores/epics/artifact-index/artifact-index-tree";
import {
  requestSidebarNodeReveal,
  useSidebarNodeRevealStore,
} from "@/stores/epics/sidebar-node-reveal-store";
import { useLeftPanelStore } from "@/stores/epics/left-panel-store";
import {
  completeArtifactIndexReveal,
  revealOffsetStatus,
  useArtifactIndexReveal,
} from "../use-artifact-index-reveal";
import { NO_INDEX_WRITES } from "@/stores/epics/artifact-index/index-write-overlay";

const EPIC = "reveal-races";
const TAB = "reveal-races-tab";

afterEach(() => {
  useSidebarNodeRevealStore.setState({
    requestsByViewTabId: {},
    visibleByViewTabId: {},
  });
  useLeftPanelStore.setState(useLeftPanelStore.getInitialState(), true);
});

it("does not reuse a retired reveal when a new request has the same nonce", async () => {
  const lane = new FakeEpicIndexLane({ autoConnect: true, mode: "sync" });
  lane.upsert([entryOf("first", {}), entryOf("second", {})]);
  const session = createArtifactIndexSession({
    epicId: EPIC,
    streamClientFactory: indexStreamClientFactory(lane),
    schedule: (task) => {
      queueMicrotask(task);
    },
    now: () => 0,
  });
  useLeftPanelStore.getState().setActivePanelId(TAB, "artifacts");
  const expand = (_position: EpicIndexPosition): void => {};
  const hook = renderHook(() =>
    useArtifactIndexReveal(session, SORT_BY_NAME, TAB, expand),
  );
  try {
    act(() => {
      requestSidebarNodeReveal(TAB, "first");
    });
    await waitFor(() =>
      expect(hook.result.current.reveal?.request.nodeId).toBe("first"),
    );
    const previous = hook.result.current.reveal;
    if (previous === null) throw new Error("first reveal did not settle");
    expect(previous.request.nonce).toBe(1);
    lane.mode = "queued";
    act(() => {
      useSidebarNodeRevealStore.setState({
        requestsByViewTabId: {},
        visibleByViewTabId: {},
      });
      requestSidebarNodeReveal(TAB, "second");
    });
    expect(
      useSidebarNodeRevealStore.getState().requestsByViewTabId[TAB]?.nonce,
    ).toBe(1);
    expect(hook.result.current.reveal).toBeNull();
    act(() => {
      completeArtifactIndexReveal(TAB, previous.request);
    });
    expect(
      useSidebarNodeRevealStore.getState().requestsByViewTabId[TAB]?.nodeId,
    ).toBe("second");
    lane.mode = "sync";
    act(() => {
      lane.flush();
    });
    await waitFor(() =>
      expect(hook.result.current.reveal?.request.nodeId).toBe("second"),
    );
  } finally {
    hook.unmount();
    session.dispose();
  }
});

it("completes a 65-step reveal within the 64-level coverage limit", async () => {
  const lane = new FakeEpicIndexLane({ autoConnect: true, mode: "sync" });
  lane.upsert(
    Array.from({ length: 65 }, (_, index) =>
      entryOf(`node-${String(index)}`, {
        parentId: index === 0 ? null : `node-${String(index - 1)}`,
      }),
    ),
  );
  const session = createArtifactIndexSession({
    epicId: EPIC,
    streamClientFactory: indexStreamClientFactory(lane),
    schedule: (task) => {
      queueMicrotask(task);
    },
    now: () => 0,
  });
  useLeftPanelStore.getState().setActivePanelId(TAB, "artifacts");
  const expanded = new Set<string>();
  const expand = (position: EpicIndexPosition): void => {
    if (position.kind === "artifact") expanded.add(position.artifactId);
  };
  const hook = renderHook(() =>
    useArtifactIndexReveal(session, SORT_BY_NAME, TAB, expand),
  );
  try {
    act(() => {
      requestSidebarNodeReveal(TAB, "node-64");
    });
    await waitFor(
      () => {
        const reveal = hook.result.current.reveal;
        expect(reveal?.request.nodeId).toBe("node-64");
        if (reveal === null) throw new Error("leaf reveal has not settled");
        expect(reveal.steps).toHaveLength(65);
        expect(revealOffsetStatus(reveal)).toBe("ready");
      },
      { timeout: 5000 },
    );
    const watches = lane.session.sentOfKind("watch");
    expect(watches.length).toBeGreaterThan(0);
    expect(
      Math.max(...watches.map((frame) => frame.levels.length)),
    ).toBeLessThanOrEqual(EPIC_INDEX_MAX_LEVELS);
    const layout = layoutArtifactIndexTree(
      session.store.getState().levels,
      {
        sort: SORT_BY_NAME,
        expanded,
        writes: NO_INDEX_WRITES,
      },
      TASK_ROOT,
    );
    expect(layout.root.flatSize).toBe(65);
    const leaf = artifactIndexTreeRowAt(layout, 64);
    expect(leaf?.kind === "artifact" && leaf.row.artifact.id).toBe("node-64");
    expect(leaf?.kind === "artifact" && leaf.current).toBe(true);
    const reveal = hook.result.current.reveal;
    if (reveal === null) throw new Error("leaf reveal has not settled");
    act(() => {
      completeArtifactIndexReveal(TAB, reveal.request);
    });
    expect(
      useSidebarNodeRevealStore.getState().requestsByViewTabId[TAB],
    ).toBeUndefined();
  } finally {
    hook.unmount();
    session.dispose();
  }
});

/** The hook on a session whose index stood, then lost that on the same subscription. */
function revealWhileStandingIsHeld() {
  const lane = new FakeEpicIndexLane({ autoConnect: true, mode: "sync" });
  lane.upsert([entryOf("first", {}), entryOf("second", {})]);
  const session = createArtifactIndexSession({
    epicId: EPIC,
    streamClientFactory: indexStreamClientFactory(lane),
    schedule: (task) => {
      queueMicrotask(task);
    },
    now: () => 0,
  });
  useLeftPanelStore.getState().setActivePanelId(TAB, "artifacts");
  const expand = (_position: EpicIndexPosition): void => {};
  const hook = renderHook(() =>
    useArtifactIndexReveal(session, SORT_BY_NAME, TAB, expand),
  );
  act(() => lane.setIndexConfirmed(false));
  expect(session.store.getState().indexConfirmed).toBe(false);
  expect(lane.session.isOpen()).toBe(true);
  const from = lane.session.sentFrames.length;
  return {
    lane,
    hook,
    /** Every frame sent since standing was lost. */
    sentSinceHold: () => lane.session.sentFrames.slice(from),
    located: () =>
      lane.session.sentOfKind("locate").map((frame) => frame.artifactId),
    regain: async (): Promise<void> => {
      await act(async () => {
        lane.setIndexConfirmed(true);
        await Promise.resolve();
      });
    },
    dispose: (): void => {
      hook.unmount();
      session.dispose();
    },
  };
}

async function reveal(nodeId: string): Promise<void> {
  await act(async () => {
    requestSidebarNodeReveal(TAB, nodeId);
    await Promise.resolve();
  });
}

it.each([
  { asked: "once", requests: ["second"] },
  { asked: "after superseding another", requests: ["first", "second"] },
])(
  "locates a reveal requested $asked during a hold only when the index stands again",
  async ({ requests }) => {
    const held = revealWhileStandingIsHeld();
    try {
      for (const nodeId of requests) await reveal(nodeId);
      expect(held.sentSinceHold()).toEqual([]);

      await held.regain();

      await waitFor(() =>
        expect(held.hook.result.current.reveal?.request.nodeId).toBe("second"),
      );
      expect(held.located()).toEqual(["second"]);
    } finally {
      held.dispose();
    }
  },
);

it("locates nothing for a reveal completed during a hold", async () => {
  const held = revealWhileStandingIsHeld();
  try {
    await reveal("second");
    const request =
      useSidebarNodeRevealStore.getState().requestsByViewTabId[TAB];
    if (request === undefined) throw new Error("expected the reveal request");
    act(() => completeArtifactIndexReveal(TAB, request));

    await held.regain();

    expect(held.sentSinceHold()).toEqual([]);
    expect(held.hook.result.current.reveal).toBeNull();
  } finally {
    held.dispose();
  }
});
