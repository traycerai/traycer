/**
 * Whether the Artifacts toolbar may export a selection: decided from the rows
 * the app holds when they prove it, and otherwise asked of the serving
 * computer once per pass. A pass belongs to the selection, the confirmation
 * and the computer it began under; only a new interaction renews it, and a
 * fresh export plan supplies the actual files after a press.
 */
import type { ReactNode } from "react";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { useEffect, useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import {
  ROOT_LEVEL,
  SORT_BY_NAME,
  entryOf,
} from "@traycer-clients/shared/epic-lanes/__testing__/epic-index-fixtures";
import type { EpicIndexCanExportSelectionResponse } from "@traycer/protocol/host/epic/index-questions";
import { useIndexExportEligibility } from "@/hooks/epic/use-index-export-eligibility";
import type { HostRpcRegistry } from "@/lib/host";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import { observeInFlightIndexQuestion } from "@/lib/host/test-support/fake-epic-index-questions";
import {
  createIndexLaneRig,
  disposeIndexLaneRig,
  type IndexLaneRig,
} from "@/lib/host/test-support/index-lane-session-rig";
import { EpicSessionHostClientContext } from "@/lib/registries/epic-session-registry";
import type { ArtifactIndexSession } from "@/stores/epics/artifact-index/artifact-index-session";
import {
  ArtifactIndexSessionContext,
  useArtifactIndexSession,
} from "@/stores/epics/artifact-index/artifact-index-session-context";
import { createArtifactPageSession } from "@/stores/epics/artifact-index/artifact-page-session";
import { createArtifactPageReaders } from "@/stores/epics/artifact-index/artifact-page-readers";
import {
  artifactIndexSelectionReducer,
  createArtifactIndexSelection,
  type ArtifactIndexSelectionState,
} from "@/stores/epics/artifact-index/artifact-index-selection";
import {
  artifactIndexTreeSelectionLayout,
  layoutArtifactIndexTree,
  TASK_ROOT,
} from "@/stores/epics/artifact-index/artifact-index-tree";
import { NO_INDEX_WRITES } from "@/stores/epics/artifact-index/index-write-overlay";

vi.mock("@/lib/host", () => ({
  useHostBinding: () => null,
  useAuthService: () => ({
    revalidateCurrentContext: () => Promise.resolve({ kind: "valid" as const }),
  }),
}));
vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: () => null,
}));
vi.mock("@/lib/host/use-durable-stream-transport", async () => {
  const { fakeDurableStreamTransports } =
    await import("@/lib/host/test-support/fake-durable-stream-transport");
  return {
    useDurableStreamTransportFactory: () =>
      fakeDurableStreamTransports().opener,
  };
});
vi.mock("@/hooks/host/use-effective-host-id", () => ({
  useEffectiveHostId: () => "host-test",
  useDerivedEffectiveHostId: () => "host-test",
}));

const EPIC_ID = "epic-export-eligibility";
const YES: EpicIndexCanExportSelectionResponse = {
  kind: "answer",
  eligible: true,
};
const NO: EpicIndexCanExportSelectionResponse = {
  kind: "answer",
  eligible: false,
};

let rig: IndexLaneRig;

const clientSwitch: {
  setClient: ((client: HostClient<HostRpcRegistry>) => void) | null;
} = { setClient: null };

function SwitchableClient(props: { readonly children: ReactNode }) {
  const [client, setClient] = useState(rig.questions.hostClient);
  useEffect(() => {
    clientSwitch.setClient = setClient;
  }, [setClient]);
  return (
    <EpicSessionHostClientContext.Provider value={client}>
      {props.children}
    </EpicSessionHostClientContext.Provider>
  );
}

function SwitchableWrapper(props: { readonly children: ReactNode }) {
  return (
    <rig.Wrapper>
      <SwitchableClient>{props.children}</SwitchableClient>
    </rig.Wrapper>
  );
}

interface Props {
  readonly include: readonly string[];
}

async function openSession(): Promise<ArtifactIndexSession> {
  const held = renderHook(() => useArtifactIndexSession(), {
    wrapper: rig.Wrapper,
  });
  await waitFor(() => expect(held.result.current).not.toBeNull());
  if (held.result.current === null) throw new Error("no index session");
  return held.result.current;
}

/** Ids that no held row names, so only the computer can say what they are. */
async function mount(include: readonly string[]) {
  const session = await openSession();
  const view = renderHook(
    (props: Props) =>
      useIndexExportEligibility({
        session,
        selection: {
          ...createArtifactIndexSelection(EPIC_ID),
          selection: {
            positions: [],
            include: [...props.include],
            exclude: [],
          },
        },
        layout: layoutArtifactIndexTree(
          session.store.getState().levels,
          {
            sort: SORT_BY_NAME,
            expanded: new Set(),
            writes: NO_INDEX_WRITES,
          },
          TASK_ROOT,
        ),
        sort: SORT_BY_NAME,
        enabled: true,
      }),
    { wrapper: SwitchableWrapper, initialProps: { include } },
  );
  return { session, view };
}

function asked(): ReadonlyArray<ReadonlyArray<string>> {
  return rig.questions
    .requests("canExportSelection")
    .map((request) => [...request.selection.include]);
}

/** What Select all means over the rows the session holds: the root as a position. */
function selectAllRoot(
  session: ArtifactIndexSession,
): ArtifactIndexSelectionState {
  const tree = layoutArtifactIndexTree(
    session.store.getState().levels,
    {
      sort: SORT_BY_NAME,
      expanded: new Set(),
      writes: NO_INDEX_WRITES,
    },
    TASK_ROOT,
  );
  let state = createArtifactIndexSelection(EPIC_ID);
  state = artifactIndexSelectionReducer(state, { type: "enter" });
  state = artifactIndexSelectionReducer(state, {
    type: "layout",
    layout: artifactIndexTreeSelectionLayout(tree),
  });
  return artifactIndexSelectionReducer(state, { type: "selectAll" });
}

/** The ids of the artifact rows the layout holds current. */
function currentIds(session: ArtifactIndexSession): string[] {
  return [
    ...layoutArtifactIndexTree(
      session.store.getState().levels,
      {
        sort: SORT_BY_NAME,
        expanded: new Set(),
        writes: NO_INDEX_WRITES,
      },
      TASK_ROOT,
    ).currentArtifacts.keys(),
  ].sort();
}

function idle(): Promise<void> {
  return waitFor(() => expect(rig.queryClient.isFetching()).toBe(0));
}

beforeEach(() => {
  rig = createIndexLaneRig({
    epicId: EPIC_ID,
    tabId: "tab-eligibility",
    lane: true,
  });
});

afterEach(() => {
  cleanup();
  disposeIndexLaneRig();
  clientSwitch.setClient = null;
});

describe("useIndexExportEligibility", () => {
  it("renews a paged selection's eligibility when an artifact moves without a deletion", async () => {
    const pages = createArtifactPageSession(EPIC_ID, undefined);
    const readers = createArtifactPageReaders(EPIC_ID, pages);
    const authorityEpoch = rig.lane.authorityEpoch;
    const attachment = pages.attach({
      authorityEpoch,
      current: () => true,
      read: () => {
        throw new Error("Eligibility must use its own host question");
      },
    });
    rig.questions.answer("canExportSelection", YES);
    const layout = layoutArtifactIndexTree(
      readers.store.getState().levels,
      {
        sort: SORT_BY_NAME,
        expanded: new Set(),
        writes: NO_INDEX_WRITES,
      },
      TASK_ROOT,
    );
    const selection: ArtifactIndexSelectionState = {
      ...createArtifactIndexSelection(EPIC_ID),
      selection: {
        positions: [
          { kind: "folder", parent: { kind: "root" }, path: "plans" },
        ],
        include: [],
        exclude: [],
      },
    };
    const view = renderHook(
      () =>
        useIndexExportEligibility({
          session: readers,
          layout,
          selection,
          sort: SORT_BY_NAME,
          enabled: true,
        }),
      {
        wrapper: ({ children }: { readonly children: ReactNode }) => (
          <SwitchableWrapper>
            <ArtifactIndexSessionContext.Provider value={readers}>
              {children}
            </ArtifactIndexSessionContext.Provider>
          </SwitchableWrapper>
        ),
      },
    );
    try {
      await waitFor(() => expect(view.result.current.eligible).toBe(true));
      const requests = rig.questions.requests("canExportSelection");
      expect(requests).toHaveLength(1);
      const deletionCue = readers.store.getState().deletionsCue;

      rig.questions.answer("canExportSelection", NO);
      act(() =>
        attachment.notice({
          kind: "artifactsChanged",
          hasBinaryPayload: false,
          authorityEpoch,
          revision: { published: 1, edits: 0 },
          deletedIds: [],
          deletionsOverflowed: false,
        }),
      );
      await waitFor(() =>
        expect(rig.questions.requests("canExportSelection")).toHaveLength(2),
      );
      await idle();
      expect(readers.store.getState().deletionsCue).toBe(deletionCue);
      expect(rig.questions.requests("canExportSelection")).toEqual([
        requests[0],
        requests[0],
      ]);
      expect(view.result.current.eligible).toBe(false);
    } finally {
      view.unmount();
      readers.dispose();
      attachment.close();
    }
  });

  it("asks the computer once for a selection the held rows cannot decide, and never on its own again", async () => {
    rig.questions.answer("canExportSelection", NO);
    const { view } = await mount(["a-1", "a-2"]);

    await waitFor(() => expect(asked()).toEqual([["a-1", "a-2"]]));
    await idle();
    view.rerender({ include: ["a-1", "a-2"] });
    await idle();

    expect(view.result.current.eligible).toBe(false);
    expect(asked()).toHaveLength(1);
  });

  it("asks nothing for a single id, which no answer could make exportable", async () => {
    rig.questions.answer("canExportSelection", YES);
    const { view } = await mount(["a-1"]);
    await idle();

    expect(view.result.current.eligible).toBe(false);
    expect(asked()).toHaveLength(0);
  });

  it("asks nothing, and agrees at once, when two held Markdown rows prove it", async () => {
    rig.questions.answer("canExportSelection", NO);
    rig.lane.upsert([
      entryOf("a-1", { kind: "spec", title: "One" }),
      entryOf("a-2", { kind: "spec", title: "Two" }),
    ]);
    const session = await openSession();
    const window = session.holdLevel(ROOT_LEVEL);
    window.setWindow({ start: 0, end: 10 });
    await waitFor(() => expect(currentIds(session)).toEqual(["a-1", "a-2"]));
    const view = renderHook(
      () =>
        useIndexExportEligibility({
          session,
          selection: {
            ...createArtifactIndexSelection(EPIC_ID),
            selection: { positions: [], include: ["a-1", "a-2"], exclude: [] },
          },
          layout: layoutArtifactIndexTree(
            session.store.getState().levels,
            {
              sort: SORT_BY_NAME,
              expanded: new Set(),
              writes: NO_INDEX_WRITES,
            },
            TASK_ROOT,
          ),
          sort: SORT_BY_NAME,
          enabled: true,
        }),
      { wrapper: rig.Wrapper },
    );

    await waitFor(() => expect(view.result.current.eligible).toBe(true));
    expect(view.result.current.isCurrent()).toBe(true);

    expect(asked()).toHaveLength(0);
    window.release();
  });

  it("refreshes a false answer only when the person's interaction renews it", async () => {
    rig.questions.answer("canExportSelection", NO);
    const { view } = await mount(["a-1", "a-2"]);
    await waitFor(() => expect(view.result.current.eligible).toBe(false));
    await idle();
    rig.questions.answer("canExportSelection", YES);

    await idle();
    expect(asked()).toHaveLength(1);
    expect(view.result.current.eligible).toBe(false);

    act(() => view.result.current.renew());

    await waitFor(() => expect(view.result.current.eligible).toBe(true));
    expect(asked()).toHaveLength(2);
  });

  it("does not renew while a question is in flight or after a positive", async () => {
    const held = rig.questions.holdNext("canExportSelection");
    rig.questions.answer("canExportSelection", YES);
    const { view } = await mount(["a-1", "a-2"]);
    await waitFor(() => expect(asked()).toHaveLength(1));

    act(() => view.result.current.renew());
    act(() => view.result.current.renew());
    expect(asked()).toHaveLength(1);

    act(() => held.release(YES));
    await waitFor(() => expect(view.result.current.eligible).toBe(true));
    act(() => view.result.current.renew());
    await idle();

    expect(asked()).toHaveLength(1);
  });

  it("uses the current eligibility pass without asking again when export starts", async () => {
    rig.questions.answer("canExportSelection", YES);
    const { view } = await mount(["a-1", "a-2"]);
    await waitFor(() => expect(view.result.current.eligible).toBe(true));

    expect(view.result.current.isCurrent()).toBe(true);
    expect(asked()).toEqual([["a-1", "a-2"]]);
  });

  it("ignores an earlier selection's answer that arrives after the next question", async () => {
    const earlier = rig.questions.holdNext("canExportSelection");
    const later = rig.questions.holdNext("canExportSelection");
    const { view } = await mount(["a-1", "a-2"]);
    expect((await earlier.requested).selection.include).toEqual(["a-1", "a-2"]);

    const previous = observeInFlightIndexQuestion(
      rig.queryClient,
      "canExportSelection",
    );
    try {
      view.rerender({ include: ["a-1", "a-3"] });
      expect((await later.requested).selection.include).toEqual(["a-1", "a-3"]);
      await act(async () => {
        earlier.release(YES);
        expect(await previous.processed).toEqual(YES);
      });
      expect(view.result.current.eligible).toBe(false);
    } finally {
      previous.unsubscribe();
    }

    act(() => later.release(YES));
    await waitFor(() => expect(view.result.current.eligible).toBe(true));
  });

  it("discards the old answer the moment the selection changes", async () => {
    rig.questions.answer("canExportSelection", YES);
    const { view } = await mount(["a-1", "a-2"]);
    await waitFor(() => expect(view.result.current.eligible).toBe(true));
    const held = rig.questions.holdNext("canExportSelection");

    view.rerender({ include: ["a-1", "a-3"] });

    expect(view.result.current.eligible).toBe(false);
    await waitFor(() => expect(asked()).toHaveLength(2));
    expect(asked()[1]).toEqual(["a-1", "a-3"]);
    act(() => held.release(YES));
    await waitFor(() => expect(view.result.current.eligible).toBe(true));
  });

  it("discards the answer when the index loses and regains its confirmation", async () => {
    rig.questions.answer("canExportSelection", YES);
    const { view } = await mount(["a-1", "a-2"]);
    await waitFor(() => expect(view.result.current.eligible).toBe(true));

    act(() => rig.lane.setIndexConfirmed(false));
    await waitFor(() => expect(view.result.current.eligible).toBe(false));
    expect(view.result.current.isCurrent()).toBe(false);
    const held = rig.questions.holdNext("canExportSelection");
    act(() => rig.lane.setIndexConfirmed(true));

    await waitFor(() => expect(asked()).toHaveLength(2));
    expect(view.result.current.eligible).toBe(false);
    act(() => held.release(YES));
    await waitFor(() => expect(view.result.current.eligible).toBe(true));
  });

  it("discards the answer when another computer serves the task", async () => {
    rig.questions.answer("canExportSelection", YES);
    const { view } = await mount(["a-1", "a-2"]);
    await waitFor(() => expect(view.result.current.eligible).toBe(true));
    const held = rig.questions.holdNext("canExportSelection");

    act(() => clientSwitch.setClient?.(rig.questions.secondHostClient));

    expect(view.result.current.eligible).toBe(false);
    await waitFor(() => expect(asked()).toHaveLength(2));
    act(() => held.release(NO));
    await idle();
    expect(view.result.current.eligible).toBe(false);
  });

  it("does not ask eligibility again when the endpoint disappears after a positive answer", async () => {
    rig.questions.answer("canExportSelection", YES);
    const { view } = await mount(["a-1", "a-2"]);
    await waitFor(() => expect(view.result.current.eligible).toBe(true));

    act(() => rig.questions.setEndpoint(false));
    await idle();
    expect(asked()).toEqual([["a-1", "a-2"]]);
  });

  it("sends no ask when a recovery sweep reaches an answered question at an unchanged confirmation", async () => {
    rig.questions.answer("canExportSelection", NO);
    const { view } = await mount(["a-1", "a-2"]);
    await waitFor(() => expect(asked()).toHaveLength(1));
    await idle();
    const hostId = rig.questions.hostClient.getActiveHostId();

    act(() => {
      createHostQueryInvalidator(rig.queryClient).invalidateHostScope(hostId, {
        refetchActive: true,
        recovery: "reconnect",
      });
    });
    await idle();
    view.rerender({ include: ["a-1", "a-2"] });
    await idle();

    expect(asked()).toHaveLength(1);
    expect(view.result.current.eligible).toBe(false);
  });

  it("turns a held pair unknown and asks when a selected row's pin reports a move before its range does", async () => {
    rig.questions.answer("canExportSelection", NO);
    rig.lane.upsert([
      entryOf("a-1", { kind: "spec", title: "One" }),
      entryOf("a-2", { kind: "spec", title: "Two" }),
    ]);
    const session = await openSession();
    const rows = session.holdLevel(ROOT_LEVEL);
    rows.setWindow({ start: 0, end: 10 });
    const releasePin = session.acquirePin("a-1", "row");
    await waitFor(() => {
      expect(currentIds(session)).toEqual(["a-1", "a-2"]);
      expect(session.store.getState().pins["a-1"].answer?.state).toBe("live");
    });
    const view = renderHook(
      () =>
        useIndexExportEligibility({
          session,
          selection: {
            ...createArtifactIndexSelection(EPIC_ID),
            selection: { positions: [], include: ["a-1", "a-2"], exclude: [] },
          },
          layout: layoutArtifactIndexTree(
            session.store.getState().levels,
            {
              sort: SORT_BY_NAME,
              expanded: new Set(),
              writes: NO_INDEX_WRITES,
            },
            TASK_ROOT,
          ),
          sort: SORT_BY_NAME,
          enabled: true,
        }),
      { wrapper: rig.Wrapper },
    );
    await waitFor(() => expect(view.result.current.eligible).toBe(true));
    expect(asked()).toHaveLength(0);
    const held = rig.questions.holdNext("canExportSelection");

    act(() => {
      session.store.setState((state) => {
        const pin = state.pins["a-1"];
        if (pin.answer?.state !== "live") throw new Error("pin is not live");
        const { artifact } = pin.answer.row;
        return {
          ...state,
          pins: {
            ...state.pins,
            "a-1": {
              ...pin,
              answer: {
                ...pin.answer,
                row: {
                  ...pin.answer.row,
                  artifact: { ...artifact, parentId: "a-2" },
                },
              },
            },
          },
        };
      });
    });

    await waitFor(() => expect(asked()).toEqual([["a-1", "a-2"]]));
    expect(view.result.current.eligible).toBe(false);
    act(() => held.release(YES));
    await waitFor(() => expect(view.result.current.eligible).toBe(true));
    releasePin();
    rows.release();
  });

  it("turns a complete one-Markdown root unknown and asks when another Markdown artifact's pin moves into the root before the root's range does", async () => {
    rig.questions.answer("canExportSelection", NO);
    rig.lane.upsert([
      entryOf("a-1", { kind: "spec", title: "One" }),
      entryOf("h-1", { kind: "html", title: "Page" }),
      entryOf("a-2", { kind: "spec", title: "Two", parentId: "a-1" }),
    ]);
    const session = await openSession();
    const rows = session.holdLevel(ROOT_LEVEL);
    rows.setWindow({ start: 0, end: 10 });
    const releasePin = session.acquirePin("a-2", "row");
    await waitFor(() => {
      const levels = [...selectAllRoot(session).layout.levels.values()];
      expect(levels).toHaveLength(1);
      expect(levels.every((level) => level.complete)).toBe(true);
      expect(currentIds(session)).toEqual(["a-1", "h-1"]);
      expect(session.store.getState().pins["a-2"].answer?.state).toBe("live");
    });
    const view = renderHook(
      () =>
        useIndexExportEligibility({
          session,
          selection: selectAllRoot(session),
          layout: layoutArtifactIndexTree(
            session.store.getState().levels,
            {
              sort: SORT_BY_NAME,
              expanded: new Set(),
              writes: NO_INDEX_WRITES,
            },
            TASK_ROOT,
          ),
          sort: SORT_BY_NAME,
          enabled: true,
        }),
      { wrapper: rig.Wrapper },
    );
    await idle();
    expect(view.result.current.eligible).toBe(false);
    expect(rig.questions.requests("canExportSelection")).toHaveLength(0);
    const held = rig.questions.holdNext("canExportSelection");

    act(() => {
      session.store.setState((state) => {
        const pin = state.pins["a-2"];
        if (pin.answer?.state !== "live") throw new Error("pin is not live");
        const { row } = pin.answer;
        return {
          ...state,
          pins: {
            ...state.pins,
            "a-2": {
              ...pin,
              answer: {
                ...pin.answer,
                row: {
                  ...row,
                  ancestors: [],
                  artifact: { ...row.artifact, parentId: null },
                },
              },
            },
          },
        };
      });
    });

    await waitFor(() =>
      expect(
        rig.questions
          .requests("canExportSelection")
          .map((request) => request.selection.positions),
      ).toEqual([[{ kind: "root" }]]),
    );
    expect(view.result.current.eligible).toBe(false);
    act(() => held.release(YES));
    await waitFor(() => expect(view.result.current.eligible).toBe(true));
    releasePin();
    rows.release();
  });

  it("does not ask while the question is not enabled", async () => {
    rig.questions.answer("canExportSelection", YES);
    const session = await openSession();
    const view = renderHook(
      () =>
        useIndexExportEligibility({
          session,
          selection: {
            ...createArtifactIndexSelection(EPIC_ID),
            selection: { positions: [], include: ["a-1", "a-2"], exclude: [] },
          },
          layout: layoutArtifactIndexTree(
            session.store.getState().levels,
            {
              sort: SORT_BY_NAME,
              expanded: new Set(),
              writes: NO_INDEX_WRITES,
            },
            TASK_ROOT,
          ),
          sort: SORT_BY_NAME,
          enabled: false,
        }),
      { wrapper: rig.Wrapper },
    );
    await idle();

    expect(view.result.current.eligible).toBe(false);
    expect(view.result.current.isCurrent()).toBe(false);
    expect(asked()).toHaveLength(0);
  });
});
