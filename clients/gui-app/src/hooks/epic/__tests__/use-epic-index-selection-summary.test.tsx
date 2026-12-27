/**
 * What deleting a whole selection also deletes, read page by page from the
 * serving computer: a completed pass is the only thing that exposes tokens or
 * counts, and a pass belongs to the computer and the confirmation it began
 * under. Driven through the real host query path against the fake index
 * lane, whose replies are checked against the protocol's schemas.
 */
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import { markTargetAnswer } from "@traycer/protocol/host-transport/remote/rpc-types";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type {
  EpicIndexSelection,
  EpicIndexSummarizeSubtreesRequest,
  EpicIndexSummarizeSubtreesResponse,
} from "@traycer/protocol/host/epic/index-questions";
import { useEpicIndexSelectionSummary } from "@/hooks/epic/use-epic-index-selection-summary";
import type { HostRpcRegistry } from "@/lib/host";
import type { ArtifactDescendantCounts } from "@/lib/epic-tree-cascade";
import {
  createIndexLaneRig,
  disposeIndexLaneRig,
  type IndexLaneRig,
} from "@/lib/host/test-support/index-lane-session-rig";
import type { ArtifactIndexSession } from "@/stores/epics/artifact-index/artifact-index-session";
import { useArtifactIndexSession } from "@/stores/epics/artifact-index/artifact-index-session-context";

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

const EPIC_ID = "epic-selection-summary";
const SELECTION: EpicIndexSelection = {
  positions: [],
  include: ["a-1", "a-2", "a-3"],
  exclude: [],
};

const NONE: ArtifactDescendantCounts = {
  spec: 0,
  ticket: 0,
  story: 0,
  review: 0,
  html: 0,
  canvas: 0,
  file: 0,
};

interface Root {
  readonly id: string;
  readonly selected: number;
  readonly tag: string;
}

/** One valid page: its roots in ascending id order and the counts it adds. */
function page(
  roots: readonly Root[],
  nextCursor: string | null,
  descendants: ArtifactDescendantCounts,
): EpicIndexSummarizeSubtreesResponse {
  return {
    kind: "answer",
    subtrees: roots.map((root) => ({
      artifactId: root.id,
      subtreeToken: `token-${root.tag}-${root.id}`,
      selected: root.selected,
    })),
    notLive: [],
    selectedByKind: {
      ...NONE,
      file: roots.reduce((sum, root) => sum + root.selected, 0),
    },
    descendantsByKind: descendants,
    nextCursor,
  };
}

function root(id: string, selected: number, tag: string): Root {
  return { id, selected, tag };
}

let rig: IndexLaneRig;

function cursors(): (string | null)[] {
  return rig.questions
    .requests("summarizeSubtrees")
    .map((request) => request.cursor);
}

/** The task's index session, once the task has opened it. */
async function openSession(): Promise<ArtifactIndexSession> {
  const held = renderHook(() => useArtifactIndexSession(), {
    wrapper: rig.Wrapper,
  });
  await waitFor(() => expect(held.result.current).not.toBeNull());
  if (held.result.current === null) throw new Error("no index session");
  return held.result.current;
}

async function mount(client: HostClient<HostRpcRegistry>) {
  const session = await openSession();
  return renderHook(
    (props: { readonly client: HostClient<HostRpcRegistry> }) =>
      useEpicIndexSelectionSummary({
        session,
        client: props.client,
        epicId: EPIC_ID,
        selection: SELECTION,
      }),
    { wrapper: rig.Wrapper, initialProps: { client } },
  );
}

/** Resolves once no question is in flight: every reply has landed. */
function idle(): Promise<void> {
  return waitFor(() => expect(rig.queryClient.isFetching()).toBe(0));
}

function requestCount(): number {
  return rig.questions.requests("summarizeSubtrees").length;
}

describe("useEpicIndexSelectionSummary", () => {
  beforeEach(() => {
    rig = createIndexLaneRig({
      epicId: EPIC_ID,
      tabId: "tab-selection-summary",
      lane: true,
    });
  });
  afterEach(() => {
    cleanup();
    disposeIndexLaneRig();
  });

  it("reads every page with the cursor the previous one gave, and answers only once the last has landed", async () => {
    const first = rig.questions.holdNext("summarizeSubtrees");
    const second = rig.questions.holdNext("summarizeSubtrees");
    const third = rig.questions.holdNext("summarizeSubtrees");
    const view = await mount(rig.questions.hostClient);

    await waitFor(() => expect(requestCount()).toBe(1));
    act(() =>
      first.release(
        page([root("a-1", 2, "p1")], "cursor-1", { ...NONE, spec: 1 }),
      ),
    );
    await waitFor(() => expect(requestCount()).toBe(2));
    expect(view.result.current.result.kind).toBe("pending");
    act(() =>
      second.release(
        page([root("a-2", 1, "p2")], "cursor-2", { ...NONE, ticket: 3 }),
      ),
    );
    await waitFor(() => expect(requestCount()).toBe(3));
    expect(view.result.current.result.kind).toBe("pending");
    act(() =>
      third.release(page([root("a-3", 4, "p3")], null, { ...NONE, spec: 2 })),
    );

    await waitFor(() => expect(view.result.current.result.kind).toBe("answer"));
    expect(cursors()).toEqual([null, "cursor-1", "cursor-2"]);
    const { result } = view.result.current;
    if (result.kind !== "answer") throw new Error("not answered");
    expect(
      result.summary.subtrees.map((subtree) => [
        subtree.artifactId,
        subtree.subtreeToken,
      ]),
    ).toEqual([
      ["a-1", "token-p1-a-1"],
      ["a-2", "token-p2-a-2"],
      ["a-3", "token-p3-a-3"],
    ]);
    expect(result.summary.selectedCount).toBe(7);
    expect(result.summary.descendantsByKind).toEqual({
      ...NONE,
      spec: 3,
      ticket: 3,
    });
  });

  it("starts again from the first page when a cursor has expired, and answers from the fresh pass alone", async () => {
    let starts = 0;
    rig.questions.answer("summarizeSubtrees", (request) => {
      if (request.cursor !== null) return { kind: "cursorExpired" };
      starts += 1;
      return starts === 1
        ? page([root("a-1", 1, "old")], "cursor-1", NONE)
        : page([root("a-1", 1, "fresh"), root("a-2", 1, "fresh")], null, NONE);
    });

    const view = await mount(rig.questions.hostClient);

    await waitFor(() => expect(view.result.current.result.kind).toBe("answer"));
    expect(cursors()).toEqual([null, "cursor-1", null]);
    const { result } = view.result.current;
    if (result.kind !== "answer") throw new Error("not answered");
    expect(result.summary.subtrees.map((s) => s.subtreeToken)).toEqual([
      "token-fresh-a-1",
      "token-fresh-a-2",
    ]);
  });

  it("clears its counts and asks for nothing more when a later page is too large", async () => {
    rig.questions.answer(
      "summarizeSubtrees",
      (request: EpicIndexSummarizeSubtreesRequest) =>
        request.cursor === null
          ? page([root("a-1", 1, "p1")], "cursor-1", { ...NONE, spec: 5 })
          : { kind: "unavailable", reason: "entryTooLarge" },
    );

    const view = await mount(rig.questions.hostClient);

    await waitFor(() =>
      expect(view.result.current.result.kind).toBe("unavailable"),
    );
    await idle();
    expect(view.result.current.result.kind).toBe("unavailable");
    expect(cursors()).toEqual([null, "cursor-1"]);
  });

  it("gives up on a page that names a root an earlier page named", async () => {
    rig.questions.answer("summarizeSubtrees", (request) =>
      request.cursor === null
        ? page([root("a-1", 1, "p1")], "cursor-1", NONE)
        : page([root("a-1", 1, "p2")], null, NONE),
    );

    const view = await mount(rig.questions.hostClient);

    await waitFor(() =>
      expect(view.result.current.result.kind).toBe("unavailable"),
    );
    await idle();
    expect(cursors()).toEqual([null, "cursor-1"]);
  });

  it("gives up on a page that hands back a cursor an earlier page gave", async () => {
    rig.questions.answer("summarizeSubtrees", (request) =>
      request.cursor === null
        ? page([root("a-1", 1, "p1")], "cursor-1", NONE)
        : page([root("a-2", 1, "p2")], "cursor-1", NONE),
    );

    const view = await mount(rig.questions.hostClient);

    await waitFor(() =>
      expect(view.result.current.result.kind).toBe("unavailable"),
    );
    await idle();
    expect(cursors()).toEqual([null, "cursor-1"]);
  });

  it("starts a selection pass when the same requester's directory row arrives and the index confirms", async () => {
    rig.questions.setEndpoint("missing");
    rig.questions.answer("summarizeSubtrees", () =>
      page([root("a-1", 1, "late")], null, NONE),
    );
    const view = await mount(rig.questions.hostClient);
    expect(view.result.current.result.kind).toBe("pending");

    act(() => rig.questions.setEndpoint(true));
    act(() => {
      rig.lane.setIndexConfirmed(false);
      rig.lane.setIndexConfirmed(true);
    });

    await waitFor(() => expect(view.result.current.result.kind).toBe("answer"));
    expect(cursors()).toEqual([null]);
  });

  it("does not let the first computer's late page, or its cursor, answer for the second", async () => {
    const first = rig.questions.holdNext("summarizeSubtrees");
    const lateFromFirstComputer = rig.questions.holdNext("summarizeSubtrees");
    rig.questions.answer("summarizeSubtrees", () =>
      page([root("a-1", 1, "second")], null, { ...NONE, ticket: 1 }),
    );
    const view = await mount(rig.questions.hostClient);
    await waitFor(() => expect(requestCount()).toBe(1));
    act(() => first.release(page([root("a-1", 1, "first")], "cursor-1", NONE)));
    await waitFor(() => expect(requestCount()).toBe(2));

    view.rerender({ client: rig.questions.secondHostClient });
    act(() =>
      lateFromFirstComputer.release(
        page([root("a-2", 1, "first-late")], null, { ...NONE, spec: 9 }),
      ),
    );
    await idle();

    // The second computer has not stood yet: nothing is asked of it and the
    // first computer's pages answer nothing.
    expect(view.result.current.result.kind).toBe("pending");
    expect(cursors()).toEqual([null, "cursor-1"]);

    // The lane confirms the index again: the second computer's pass starts
    // from the first page.
    act(() => {
      rig.lane.setIndexConfirmed(false);
      rig.lane.setIndexConfirmed(true);
    });

    await waitFor(() => expect(view.result.current.result.kind).toBe("answer"));
    expect(cursors()).toEqual([null, "cursor-1", null]);
    const { result } = view.result.current;
    if (result.kind !== "answer") throw new Error("not answered");
    expect(result.summary.subtrees.map((s) => s.subtreeToken)).toEqual([
      "token-second-a-1",
    ]);
    expect(result.summary.descendantsByKind).toEqual({ ...NONE, ticket: 1 });
  });

  it("stops a continuation of the first computer that is still queued behind another read when the second computer takes over", async () => {
    const first = rig.questions.holdNext("summarizeSubtrees");
    const second = rig.questions.holdNext("summarizeSubtrees");
    rig.questions.answer("summarizeSubtrees", () =>
      page([root("a-1", 1, "queued")], "cursor-1", NONE),
    );
    const reader = await mount(rig.questions.hostClient);
    await waitFor(() => expect(requestCount()).toBe(1));
    act(() =>
      first.release(page([root("a-1", 1, "reader")], "cursor-1", NONE)),
    );
    await waitFor(() => expect(requestCount()).toBe(2));
    // A second reader of the same selection reads its first page at once, and
    // its continuation waits behind the reader's page 2, which is still out.
    const queued = await mount(rig.questions.hostClient);
    await waitFor(() => expect(requestCount()).toBe(3));
    expect(cursors()).toEqual([null, "cursor-1", null]);

    queued.rerender({ client: rig.questions.secondHostClient });
    act(() => second.release(page([root("a-2", 1, "reader")], null, NONE)));
    await waitFor(() =>
      expect(reader.result.current.result.kind).toBe("answer"),
    );
    await idle();

    // The queued continuation never reached the computer, and answers nothing.
    expect(cursors()).toEqual([null, "cursor-1", null]);
    expect(queued.result.current.result.kind).toBe("pending");
  });

  it("stops a retry of a continuation the computer refused as invalid", async () => {
    rig.questions.answer("summarizeSubtrees", (request) => {
      if (request.cursor === null) {
        return page([root("a-1", 1, "p1")], "cursor-1", NONE);
      }
      const error = new HostRpcError({
        code: "E_INVALID_ARGUMENT",
        message: "That cursor is not for this selection.",
        requestId: "refused-cursor",
        method: "epic.index.summarizeSubtrees",
        fatalDetails: null,
      });
      markTargetAnswer(error);
      throw error;
    });

    const view = await mount(rig.questions.hostClient);

    await waitFor(() =>
      expect(view.result.current.result.kind).toBe("unavailable"),
    );
    await idle();
    expect(cursors()).toEqual([null, "cursor-1"]);
  });

  it("starts over from the first page when the lane confirms again after a not-open answer", async () => {
    let asked = 0;
    rig.questions.answer("summarizeSubtrees", () => {
      asked += 1;
      return asked === 1
        ? { kind: "unavailable", reason: "notOpen" }
        : page([root("a-1", 1, "after")], null, NONE);
    });

    const view = await mount(rig.questions.hostClient);
    await waitFor(() =>
      expect(view.result.current.result.kind).toBe("unavailable"),
    );
    expect(cursors()).toEqual([null]);
    act(() => {
      rig.lane.setIndexConfirmed(false);
      rig.lane.setIndexConfirmed(true);
    });

    await waitFor(() => expect(view.result.current.result.kind).toBe("answer"));
    expect(cursors()).toEqual([null, null]);
  });

  it("drops the pages it read and starts at the first page when a later page says not open and the lane confirms again", async () => {
    let starts = 0;
    rig.questions.answer("summarizeSubtrees", (request) => {
      if (request.cursor !== null)
        return { kind: "unavailable", reason: "notOpen" };
      starts += 1;
      return starts === 1
        ? page([root("a-1", 1, "before")], "cursor-1", NONE)
        : page([root("a-1", 1, "after")], null, NONE);
    });

    const view = await mount(rig.questions.hostClient);
    await waitFor(() =>
      expect(view.result.current.result.kind).toBe("unavailable"),
    );
    expect(cursors()).toEqual([null, "cursor-1"]);
    act(() => {
      rig.lane.setIndexConfirmed(false);
      rig.lane.setIndexConfirmed(true);
    });

    await waitFor(() => expect(view.result.current.result.kind).toBe("answer"));
    expect(cursors()).toEqual([null, "cursor-1", null]);
    const { result } = view.result.current;
    if (result.kind !== "answer") throw new Error("not answered");
    expect(result.summary.subtrees.map((s) => s.subtreeToken)).toEqual([
      "token-after-a-1",
    ]);
  });
});
