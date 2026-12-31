import { Suspense, use, useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { act, render, renderHook, within } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";
import { createStore, type StoreApi } from "zustand/vanilla";
import { useStore } from "zustand";
import type { ChatTranscriptLayoutHandle } from "@/components/chat/chat-messages";
import { useChatTileRevealPaintHold } from "@/components/epic-canvas/renderers/chat-tile-reveal-paint-hold";
import {
  isTileSurfacePaintHeld,
  resetTileSurfaceEnvironmentRegistryForTesting,
  subscribeTileSurfacePaintHold,
} from "@/components/epic-canvas/surface-host/tile-surface-environment-registry";
import {
  useSurfaceViewStore,
  type SurfaceReveal,
  type SurfaceViewPolicy,
} from "@/stores/chats/surface-view-store";

interface Session {
  readonly rows: number;
  readonly streaming: boolean;
  readonly note: string;
}

function createSession(): StoreApi<Session> {
  return createStore<Session>(() => ({
    rows: 1,
    streaming: false,
    note: "a",
  }));
}

function patch(store: StoreApi<Session>, next: Partial<Session>): void {
  act(() => {
    store.setState(next);
  });
}

const atRest = (state: Session): boolean => !state.streaming;
const select = (state: Session): { readonly rows: number } => ({
  rows: state.rows,
});
const POLICY: SurfaceViewPolicy<Session, { readonly rows: number }> = {
  atRest,
  drawsSnapshot: () => true,
  select,
};
const FIRST_MOUNT_POLICY: SurfaceViewPolicy<
  Session,
  { readonly rows: number }
> = { ...POLICY, drawsSnapshot: () => false };

/** `requestIdleCallback` held until the test runs it. */
let idleQueue: Map<number, () => void>;
let nextIdleId: number;

function runIdle(): void {
  const pending = [...idleQueue.values()];
  idleQueue.clear();
  act(() => {
    for (const run of pending) run();
  });
}

beforeEach(() => {
  idleQueue = new Map();
  nextIdleId = 1;
  window.requestIdleCallback = (run) => {
    const id = nextIdleId++;
    idleQueue.set(id, () => {
      run({ didTimeout: false, timeRemaining: () => 0 });
    });
    return id;
  };
  window.cancelIdleCallback = (id) => {
    idleQueue.delete(id);
  };
});

interface Probe {
  renders: number;
  rows: number;
}

function mountView(input: {
  readonly store: StoreApi<Session>;
  readonly visible: boolean;
}) {
  const probe: Probe = { renders: 0, rows: -1 };
  const hook = renderHook(
    (props: {
      readonly store: StoreApi<Session>;
      readonly visible: boolean;
    }) => {
      const view = useSurfaceViewStore(props.store, props.visible, POLICY);
      const rows = useStore(view.store, (state) => state.rows);
      probe.renders += 1;
      probe.rows = rows;
      return view;
    },
    { initialProps: input },
  );
  return { probe, ...hook };
}

describe("useSurfaceViewStore", () => {
  it("renders from the live store while visible and follows it", () => {
    const store = createSession();
    const { probe } = mountView({ store, visible: true });
    expect(probe.rows).toBe(1);
    patch(store, { streaming: true, rows: 2 });
    expect(probe.rows).toBe(2);
    patch(store, { rows: 3 });
    expect(probe.rows).toBe(3);
  });

  it("does not render a hidden stream and keeps the slice from the hide", () => {
    const store = createSession();
    const { probe, rerender } = mountView({ store, visible: true });
    patch(store, { streaming: true, rows: 2 });
    rerender({ store, visible: false });
    const rendersAtHide = probe.renders;
    patch(store, { rows: 3 });
    patch(store, { rows: 4 });
    runIdle();
    expect(probe.renders).toBe(rendersAtHide);
    expect(probe.rows).toBe(2);
  });

  it("reads a snapshot in the first render of a surface born hidden", () => {
    const store = createSession();
    store.setState({ streaming: true, rows: 5 });
    const { probe, result } = mountView({ store, visible: false });
    const rendersAtMount = probe.renders;
    expect(probe.rows).toBe(5);
    patch(store, { rows: 6 });
    expect(probe.renders).toBe(rendersAtMount);
    expect(probe.rows).toBe(5);
    expect(result.current.store).not.toBe(store);
  });

  it("catches up at idle once the session is at rest, and a no-op does not render", () => {
    const store = createSession();
    const { probe, result, rerender } = mountView({ store, visible: true });
    patch(store, { streaming: true, rows: 2 });
    rerender({ store, visible: false });
    patch(store, { rows: 3 });
    expect(probe.rows).toBe(2);

    patch(store, { streaming: false });
    expect(probe.rows).toBe(2);
    expect(idleQueue.size).toBe(1);
    runIdle();
    expect(probe.rows).toBe(3);

    const snapshotStore = result.current.store;
    patch(store, { note: "b" });
    runIdle();
    expect(result.current.store).toBe(snapshotStore);
    patch(store, { rows: 4 });
    runIdle();
    expect(probe.rows).toBe(4);
  });

  describe("reveal", () => {
    it("is behind only when the selected slice changed while hidden", () => {
      const store = createSession();
      const { result, rerender } = mountView({ store, visible: true });
      expect(result.current.reveal).toBeNull();

      patch(store, { streaming: true });
      rerender({ store, visible: false });
      patch(store, { note: "b" });
      rerender({ store, visible: true });
      expect(result.current.reveal?.behind).toBe(false);

      rerender({ store, visible: false });
      patch(store, { rows: 9 });
      rerender({ store, visible: true });
      expect(result.current.reveal?.behind).toBe(true);
    });

    it("is a new object per reveal and the same one across later renders", () => {
      const store = createSession();
      const { result, rerender } = mountView({ store, visible: true });
      rerender({ store, visible: false });
      rerender({ store, visible: true });
      const first = result.current.reveal;
      expect(first).not.toBeNull();
      patch(store, { note: "b" });
      rerender({ store, visible: true });
      expect(result.current.reveal).toBe(first);

      rerender({ store, visible: false });
      rerender({ store, visible: true });
      expect(result.current.reveal).not.toBe(first);
    });
  });

  it("resets to a new store identity", () => {
    const first = createSession();
    const { probe, result, rerender } = mountView({
      store: first,
      visible: false,
    });
    const second = createSession();
    second.setState({ rows: 7 });
    rerender({ store: second, visible: true });
    expect(probe.rows).toBe(7);
    expect(result.current.store).toBe(second);
    expect(result.current.reveal).toBeNull();
    patch(second, { rows: 8 });
    expect(probe.rows).toBe(8);
  });

  it("drops the old store's pending catch-up when a hidden surface gets another store", () => {
    const first = createSession();
    first.setState({ rows: 3 });
    const { probe, rerender, unmount } = mountView({
      store: first,
      visible: false,
    });
    patch(first, { rows: 4 });
    expect(idleQueue.size).toBe(1);

    const second = createSession();
    second.setState({ rows: 7 });
    rerender({ store: second, visible: false });
    // Only the new store's.
    expect(idleQueue.size).toBe(1);
    runIdle();
    expect(probe.rows).toBe(7);

    patch(first, { rows: 5 });
    expect(idleQueue.size).toBe(0);

    patch(second, { rows: 8 });
    expect(idleQueue.size).toBe(1);
    unmount();
    expect(idleQueue.size).toBe(0);
  });

  describe("a catch-up that first mounts what the surface draws", () => {
    const NEVER = new Promise<never>(() => {});

    /** Draws `rows`; mounting rows is what suspends, as a list's first mount can. */
    function Probe(props: {
      readonly store: StoreApi<Session>;
      readonly policy: SurfaceViewPolicy<Session, { readonly rows: number }>;
    }) {
      const view = useSurfaceViewStore(props.store, false, props.policy);
      const rows = useStore(view.store, (state) => state.rows);
      if (rows > 1) use(NEVER);
      return <p>rows {rows}</p>;
    }

    function mountHidden(
      policy: SurfaceViewPolicy<Session, { readonly rows: number }>,
    ): HTMLElement {
      const store = createSession();
      const { container } = render(
        <Suspense fallback={<p>loading</p>}>
          <Probe store={store} policy={policy} />
        </Suspense>,
      );
      patch(store, { rows: 2 });
      runIdle();
      return container;
    }

    it("commits as an ordinary update when the surface does not draw the snapshot yet", () => {
      const container = mountHidden(FIRST_MOUNT_POLICY);
      expect(within(container).getByText("loading")).not.toBeNull();
    });

    it("runs in a transition once the surface draws the snapshot, keeping what it showed", () => {
      const container = mountHidden(POLICY);
      expect(within(container).queryByText("loading")).toBeNull();
      expect(within(container).getByText("rows 1")).not.toBeNull();
    });
  });
});

describe("a reveal while an idle catch-up is still pending in its transition", () => {
  const INSTANCE_ID = "chat-1";
  let committedReveals: SurfaceReveal[];
  let laidOutWaits: Array<{
    readonly answer: () => void;
    readonly answered: Promise<unknown>;
  }>;
  let holdStates: boolean[];

  /** A transcript that answers `whenLaidOut` only when the test says. */
  const layout: ChatTranscriptLayoutHandle = {
    placeForOtherView: () => null,
    whenLaidOut: () => {
      let answer = (): void => {};
      const answered = new Promise<"laid-out">((resolve) => {
        answer = () => {
          resolve("laid-out");
        };
      });
      laidOutWaits.push({ answer, answered });
      return answered;
    },
  };

  function Tile(props: {
    readonly store: StoreApi<Session>;
    readonly visible: boolean;
  }) {
    const view = useSurfaceViewStore(props.store, props.visible, POLICY);
    const rows = useStore(view.store, (state) => state.rows);
    const layoutHandleRef = useRef<ChatTranscriptLayoutHandle | null>(layout);
    useChatTileRevealPaintHold({
      instanceId: INSTANCE_ID,
      epicId: "epic-1",
      chatId: "chat-1",
      visible: props.visible,
      reveal: view.reveal,
      layoutHandleRef,
    });
    const { reveal } = view;
    useEffect(() => {
      if (reveal !== null && !committedReveals.includes(reveal)) {
        committedReveals.push(reveal);
      }
    }, [reveal]);
    return <p data-testid="rows">{rows}</p>;
  }

  let setVisible: (visible: boolean) => void;

  /** A tile whose visibility the test flips, so each flip can be its own commit. */
  function Harness(props: { readonly store: StoreApi<Session> }) {
    const [visible, setVisibleState] = useState(true);
    useEffect(() => {
      setVisible = setVisibleState;
    }, []);
    return <Tile store={props.store} visible={visible} />;
  }

  /** Hidden at rest behind a turn that streamed while hidden, catch-up queued. */
  function mountHiddenAtRest() {
    const store = createSession();
    const view = render(<Harness store={store} />);
    patch(store, { streaming: true, rows: 2 });
    act(() => setVisible(false));
    patch(store, { rows: 3 });
    patch(store, { streaming: false });
    expect(idleQueue.size).toBe(1);
    return { store, view };
  }

  /** Dispatches the idle catch-up, then does `urgent` before its transition commits. */
  function duringPendingCatchUp(urgent: () => void): void {
    act(() => {
      const pending = [...idleQueue.values()];
      idleQueue.clear();
      for (const run of pending) run();
      urgent();
    });
  }

  beforeEach(() => {
    committedReveals = [];
    laidOutWaits = [];
    holdStates = [];
    resetTileSurfaceEnvironmentRegistryForTesting();
    subscribeTileSurfacePaintHold(INSTANCE_ID, () => {
      holdStates.push(isTileSurfacePaintHeld(INSTANCE_ID));
    });
  });

  it("reveals once: the transition that commits after the reveal mints no second reveal", () => {
    mountHiddenAtRest();

    duringPendingCatchUp(() => {
      flushSync(() => setVisible(true));
    });

    expect(committedReveals).toHaveLength(1);
    expect(committedReveals[0]?.behind).toBe(true);
  });

  it("keeps the paint hold taken until the transcript answers, never released and re-taken", async () => {
    mountHiddenAtRest();

    duringPendingCatchUp(() => {
      flushSync(() => setVisible(true));
    });

    expect(holdStates).toEqual([true]);
    expect(laidOutWaits).toHaveLength(1);
    const [wait] = laidOutWaits;
    await act(async () => {
      wait.answer();
      await wait.answered;
    });
    expect(holdStates).toEqual([true, false]);
  });

  it("shows the second hide's snapshot when the surface is hidden again before the transition commits", () => {
    const { store, view } = mountHiddenAtRest();

    duringPendingCatchUp(() => {
      flushSync(() => setVisible(true));
      flushSync(() => store.setState({ rows: 4 }));
      flushSync(() => setVisible(false));
    });

    expect(within(view.container).getByTestId("rows").textContent).toBe("4");
  });
});
