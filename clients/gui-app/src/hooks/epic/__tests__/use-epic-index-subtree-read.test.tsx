/**
 * What deleting one artifact also deletes, as the serving computer counts it:
 * the hook answers only from an answer that names exactly the artifact asked
 * about, under a real task session served by the fake index lane.
 */
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { EpicIndexSummarizeSubtreesResponse } from "@traycer/protocol/host/epic/index-questions";
import { useEpicIndexSubtreeRead } from "@/hooks/epic/use-epic-index-subtree-read";
import { useEpicSessionHostClient } from "@/hooks/epic/use-epic-session-host-client";
import type { EpicIndexArtifact } from "@traycer/protocol/host/epic/index-subscribe";
type ArtifactDescendantCounts = Readonly<
  Record<EpicIndexArtifact["kind"], number>
>;
import {
  createIndexLaneRig,
  disposeIndexLaneRig,
  type IndexLaneRig,
} from "@/lib/host/test-support/index-lane-session-rig";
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

const EPIC_ID = "epic-subtree-descendants";
const ARTIFACT_ID = "b-target";

const NONE: ArtifactDescendantCounts = {
  spec: 0,
  ticket: 0,
  story: 0,
  review: 0,
  html: 0,
  canvas: 0,
  file: 0,
};
const TWO_SPECS: ArtifactDescendantCounts = { ...NONE, spec: 2 };

function liveSubtree(artifactId: string) {
  return { artifactId, subtreeToken: `token-${artifactId}`, selected: 1 };
}

function answerOf(
  subtrees: readonly string[],
  notLive: readonly string[],
  counts: ArtifactDescendantCounts,
): EpicIndexSummarizeSubtreesResponse {
  return {
    kind: "answer",
    descendantsByKind: counts,
    selectedByKind: { ...NONE, file: subtrees.length },
    notLive: [...notLive],
    subtrees: subtrees.map(liveSubtree),
    nextCursor: null,
  };
}

/** The single-row request: the one id included, no position, from the start. */
function requestFor(artifactId: string) {
  return {
    epicId: EPIC_ID,
    selection: { positions: [], include: [artifactId], exclude: [] },
    cursor: null,
  };
}

let rig: IndexLaneRig;

/** Resolves once no question is in flight: every reply has landed. */
function answered(): Promise<void> {
  return waitFor(() => expect(rig.queryClient.isFetching()).toBe(0));
}

function mount(artifactId: string | null) {
  return renderHook(
    (props: { readonly artifactId: string | null }) =>
      useEpicIndexSubtreeRead(
        {
          session: useArtifactIndexSession(),
          client: useEpicSessionHostClient(),
          epicId: EPIC_ID,
          artifactId: props.artifactId,
        },
        undefined,
      ).answer?.descendantsByKind ?? null,
    { wrapper: rig.Wrapper, initialProps: { artifactId } },
  );
}

describe("useEpicIndexSubtreeRead", () => {
  beforeEach(() => {
    rig = createIndexLaneRig({
      epicId: EPIC_ID,
      tabId: "tab-subtree-descendants",
      lane: true,
    });
  });
  afterEach(() => {
    cleanup();
    disposeIndexLaneRig();
  });

  it("shows counts when the same requester's directory row arrives", async () => {
    rig.questions.setEndpoint("missing");
    rig.questions.answer(
      "summarizeSubtrees",
      answerOf([ARTIFACT_ID], [], TWO_SPECS),
    );
    const view = renderHook(
      () => {
        const client = useEpicSessionHostClient();
        const counts =
          useEpicIndexSubtreeRead(
            {
              session: useArtifactIndexSession(),
              client,
              epicId: EPIC_ID,
              artifactId: ARTIFACT_ID,
            },
            undefined,
          ).answer?.descendantsByKind ?? null;
        return { client, counts };
      },
      { wrapper: rig.Wrapper },
    );
    await waitFor(() =>
      expect(view.result.current.client).toBe(rig.questions.hostClient),
    );
    expect(view.result.current.counts).toBeNull();

    act(() => rig.questions.setEndpoint(true));

    await waitFor(() => expect(view.result.current.counts).toEqual(TWO_SPECS));
  });

  it("gives the counts of an answer that names the artifact", async () => {
    rig.questions.answer(
      "summarizeSubtrees",
      answerOf([ARTIFACT_ID], [], TWO_SPECS),
    );

    const view = mount(ARTIFACT_ID);

    await waitFor(() => expect(view.result.current).toEqual(TWO_SPECS));
    expect(rig.questions.requests("summarizeSubtrees")).toEqual([
      requestFor(ARTIFACT_ID),
    ]);
  });

  it("gives the counts of an answer that names the artifact as not live", async () => {
    rig.questions.answer(
      "summarizeSubtrees",
      answerOf([], [ARTIFACT_ID], NONE),
    );

    const view = mount(ARTIFACT_ID);

    await waitFor(() => expect(view.result.current).toEqual(NONE));
  });

  it.each([
    {
      case: "another artifact",
      answer: answerOf(["c-other"], [], TWO_SPECS),
    },
    {
      case: "two artifacts, one of them the one asked about",
      answer: answerOf([ARTIFACT_ID, "c-other"], [], TWO_SPECS),
    },
    {
      case: "another artifact as not live",
      answer: answerOf([], ["c-other"], NONE),
    },
    {
      case: "the artifact, with a page still to come",
      answer: {
        ...answerOf([ARTIFACT_ID], [], TWO_SPECS),
        nextCursor: "cursor-1",
      },
    },
  ])("shows no count for an answer naming $case", async ({ answer }) => {
    rig.questions.answer("summarizeSubtrees", answer);

    const view = mount(ARTIFACT_ID);

    await waitFor(() =>
      expect(rig.questions.requests("summarizeSubtrees")).toHaveLength(1),
    );
    await answered();
    expect(view.result.current).toBeNull();
    expect(rig.questions.requests("summarizeSubtrees")).toHaveLength(1);
  });

  it("shows no count for an `unavailable` answer", async () => {
    rig.questions.answer("summarizeSubtrees", {
      kind: "unavailable",
      reason: "loading",
    });

    const view = mount(ARTIFACT_ID);

    await waitFor(() =>
      expect(
        rig.questions.requests("summarizeSubtrees").length,
      ).toBeGreaterThan(0),
    );
    expect(view.result.current).toBeNull();
  });

  it("shows no count for a completed answer naming the artifact whose subtree selects more than the one row", async () => {
    rig.questions.answer("summarizeSubtrees", {
      kind: "answer",
      descendantsByKind: TWO_SPECS,
      selectedByKind: { ...NONE, file: 1, spec: 1 },
      notLive: [],
      subtrees: [{ ...liveSubtree(ARTIFACT_ID), selected: 2 }],
      nextCursor: null,
    });

    const view = mount(ARTIFACT_ID);

    await waitFor(() =>
      expect(rig.questions.requests("summarizeSubtrees")).toHaveLength(1),
    );
    await answered();
    expect(view.result.current).toBeNull();
    expect(rig.questions.requests("summarizeSubtrees")).toEqual([
      requestFor(ARTIFACT_ID),
    ]);
  });

  it("shows no count, and asks no further page, when an entry is too large", async () => {
    rig.questions.answer("summarizeSubtrees", {
      kind: "unavailable",
      reason: "entryTooLarge",
    });

    const view = mount(ARTIFACT_ID);

    await waitFor(() =>
      expect(rig.questions.requests("summarizeSubtrees")).toHaveLength(1),
    );
    await answered();
    expect(view.result.current).toBeNull();
    expect(rig.questions.requests("summarizeSubtrees")).toEqual([
      requestFor(ARTIFACT_ID),
    ]);
  });

  it("asks nothing while no artifact is named, and asks for the one named once it is", async () => {
    rig.questions.answer(
      "summarizeSubtrees",
      answerOf([ARTIFACT_ID], [], TWO_SPECS),
    );

    const view = mount(null);
    await answered();
    expect(rig.questions.requests("summarizeSubtrees")).toHaveLength(0);
    expect(view.result.current).toBeNull();

    view.rerender({ artifactId: ARTIFACT_ID });

    await waitFor(() => expect(view.result.current).toEqual(TWO_SPECS));
    expect(rig.questions.requests("summarizeSubtrees")).toHaveLength(1);
  });
});
