/**
 * The confirmation of deleting a selection read through the index lane: it
 * confirms only a completed summary, sends one checked delete per outermost
 * root with the token the person saw, and reports each root's outcome by the
 * rows it covered. Mounted for real against the fake index lane; the summary
 * and delete replies are checked against the protocol's schemas.
 */
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { entryOf } from "@traycer-clients/shared/epic-lanes/__testing__/epic-index-fixtures";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import { DEFAULT_TRANSPORT_RETRY_POLICY } from "@traycer-clients/shared/host-transport/retrying-messenger";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import {
  recordNegotiatedHostMethods,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { markTargetAnswer } from "@traycer/protocol/host-transport/remote/rpc-types";
import type { EpicIndexSummarizeSubtreesResponse } from "@traycer/protocol/host/epic/index-questions";
import {
  IndexedBulkDeleteDialog,
  type IndexedDeleteSelection,
  type SingleSelectedArtifact,
} from "@/components/epic-canvas/sidebar/indexed-bulk-delete-dialog";
import type { ArtifactDescendantCounts } from "@/lib/epic-tree-cascade";
import {
  createAttestedIndexLaneRig,
  disposeIndexLaneRig,
  type IndexLaneRig,
} from "@/lib/host/test-support/index-lane-session-rig";
import * as writePressModule from "@/hooks/use-write-press";
import { PressLegs } from "@/hooks/use-write-press";
import { useArtifactIndexSession } from "@/stores/epics/artifact-index/artifact-index-session-context";
import {
  TILES_AFTER_CHECKED_DELETE,
  TILES_UNTOUCHED,
  twoTabArtifactTiles,
} from "@/components/epic-canvas/sidebar/test-support/open-artifact-tiles-in-two-tabs";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";

const toasts = vi.hoisted(() => ({ messages: [] as string[] }));
vi.mock("sonner", () => {
  const record = (message: unknown): string => {
    if (typeof message === "string") toasts.messages.push(message);
    return "toast";
  };
  return {
    toast: Object.assign(record, {
      error: record,
      message: record,
      warning: record,
      info: record,
      success: record,
      dismiss: () => undefined,
    }),
  };
});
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

const EPIC_ID = "epic-bulk-delete";
const TAB_ID = "tab-bulk-delete";
const tiles = twoTabArtifactTiles(EPIC_ID, TAB_ID, "tab-bulk-delete-other");

const NONE: ArtifactDescendantCounts = {
  spec: 0,
  ticket: 0,
  story: 0,
  review: 0,
  html: 0,
  canvas: 0,
  file: 0,
};
const DELETED: ArtifactDescendantCounts = NONE;

interface Root {
  readonly id: string;
  readonly selected: number;
  readonly tag: string;
}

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

const DELETE_OK = { outcome: "deleted", descendantsByKind: DELETED } as const;

let rig: IndexLaneRig;
/** What a computer that serves the checked delete negotiated. */
const CHECKED_COMPUTER = ["epic.index.deleteSubtree", "epic.deleteArtifact"];
/** What a computer that serves only the unchecked delete negotiated. */
const LEGACY_COMPUTER = ["epic.deleteArtifact"];
/** Whether the selection the dialog was opened for still stands. */
const selection = { current: true };
const onClose = vi.fn<() => void>();
const onDeletedSelection = vi.fn<() => void>();
const onRootsEnded = vi.fn<(ended: ReadonlySet<string>) => void>();

function selectionOf(
  ids: readonly string[],
  selectedCount: number,
  onlySelected: SingleSelectedArtifact | null,
): IndexedDeleteSelection {
  return {
    selection: { positions: [], include: [...ids], exclude: [] },
    selectedCount,
    onlySelected,
  };
}

function Harness(props: {
  readonly snapshot: IndexedDeleteSelection;
  readonly readHeldTitle: (target: SingleSelectedArtifact) => string | null;
}) {
  const session = useArtifactIndexSession();
  if (session === null) return null;
  return (
    <IndexedBulkDeleteDialog
      session={session}
      tabId={TAB_ID}
      snapshot={props.snapshot}
      returnFocusTo={document.createElement("button")}
      readHeldTitle={props.readHeldTitle}
      selectionIsCurrent={() => selection.current}
      onClose={onClose}
      currentSelection={props.snapshot.selection}
      onDeletedSelection={onDeletedSelection}
      onRootsEnded={onRootsEnded}
    />
  );
}

function open(
  snapshot: IndexedDeleteSelection,
  readHeldTitle: (target: SingleSelectedArtifact) => string | null,
) {
  return render(<Harness snapshot={snapshot} readHeldTitle={readHeldTitle} />, {
    wrapper: rig.Wrapper,
  });
}

async function dialog(): Promise<HTMLElement> {
  return screen.findByRole("dialog");
}

function isDisabled(element: HTMLElement): boolean {
  return (
    (element as HTMLButtonElement).disabled ||
    element.getAttribute("aria-disabled") === "true" ||
    element.hasAttribute("data-disabled")
  );
}

async function confirmButton(): Promise<HTMLElement> {
  return within(await dialog()).getByTestId("confirm-action");
}

async function confirmEnabled(): Promise<HTMLElement> {
  await waitFor(async () =>
    expect(isDisabled(await confirmButton())).toBe(false),
  );
  return confirmButton();
}

function summaryCursors(): (string | null)[] {
  return rig.questions
    .requests("summarizeSubtrees")
    .map((request) => request.cursor);
}

function deleteRequests() {
  return rig.questions.requests("deleteSubtree");
}

function legacyRequests() {
  return rig.questions.requests("deleteArtifact");
}

function moveConfirmation(): void {
  act(() => {
    rig.lane.setIndexConfirmed(false);
    rig.lane.setIndexConfirmed(true);
  });
}

const NO_HELD_TITLE = (): null => null;

const THREE_ROOTS = selectionOf(["a-1", "a-2", "a-3"], 5, null);

beforeEach(() => {
  toasts.messages.length = 0;
  onClose.mockReset();
  onDeletedSelection.mockReset();
  onRootsEnded.mockReset();
  rig = createAttestedIndexLaneRig({
    epicId: EPIC_ID,
    tabId: TAB_ID,
  });
  vi.spyOn(DEFAULT_TRANSPORT_RETRY_POLICY, "sleep").mockResolvedValue();
  selection.current = true;
  recordNegotiatedHostMethods(mockLocalHostEntry.hostId, CHECKED_COMPUTER);
});

afterEach(() => {
  resetNegotiatedManifests();
  cleanup();
  disposeIndexLaneRig();
  vi.restoreAllMocks();
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
});

describe("IndexedBulkDeleteDialog on a multi-page selection", () => {
  it("stays unconfirmable until the last page has landed, then sends one delete per outermost root with its own token and action", async () => {
    tiles.open(["a-1", "a-2"]);
    const first = rig.questions.holdNext("summarizeSubtrees");
    const second = rig.questions.holdNext("summarizeSubtrees");
    rig.questions.answer("deleteSubtree", DELETE_OK);
    open(selectionOf(["a-1", "a-2"], 5, null), NO_HELD_TITLE);
    await waitFor(() => expect(summaryCursors()).toEqual([null]));

    act(() => first.release(page([root("a-1", 3, "p1")], "cursor-1", NONE)));
    await waitFor(() => expect(summaryCursors()).toEqual([null, "cursor-1"]));
    expect(isDisabled(await confirmButton())).toBe(true);
    fireEvent.click(await confirmButton());
    expect(deleteRequests()).toHaveLength(0);

    act(() => second.release(page([root("a-2", 2, "p2")], null, NONE)));
    fireEvent.click(await confirmEnabled());

    await waitFor(() => expect(onDeletedSelection).toHaveBeenCalledTimes(1));
    expect(deleteRequests().map((r) => [r.artifactId, r.subtreeToken])).toEqual(
      [
        ["a-1", "token-p1-a-1"],
        ["a-2", "token-p2-a-2"],
      ],
    );
    expect(new Set(deleteRequests().map((r) => r.actionId)).size).toBe(2);
    expect(legacyRequests()).toHaveLength(0);
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(tiles.stateOf("a-1")).toEqual(TILES_AFTER_CHECKED_DELETE);
    expect(tiles.stateOf("a-2")).toEqual(TILES_AFTER_CHECKED_DELETE);
  });

  it("reports a partly applied delete by the rows each root covered, and applies only the roots that were deleted", async () => {
    tiles.open(["a-1", "a-2"]);
    rig.questions.answer("summarizeSubtrees", () =>
      page([root("a-1", 3, "p"), root("a-2", 2, "p")], null, NONE),
    );
    rig.questions.answer("deleteSubtree", (request) =>
      request.artifactId === "a-1" ? DELETE_OK : { outcome: "withheld" },
    );
    open(selectionOf(["a-1", "a-2"], 5, null), NO_HELD_TITLE);

    fireEvent.click(await confirmEnabled());

    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    expect(toasts.messages).toEqual([
      "Deleted 3 of 5 selected artifacts. 2 couldn't be deleted.",
    ]);
    expect(onDeletedSelection).not.toHaveBeenCalled();
    expect(tiles.stateOf("a-1")).toEqual(TILES_AFTER_CHECKED_DELETE);
    expect(tiles.stateOf("a-2")).toEqual(TILES_UNTOUCHED);
  });

  it("reads the selection again, and sends the fresh token under a new action, when a root has changed", async () => {
    let reads = 0;
    rig.questions.answer("summarizeSubtrees", () => {
      reads += 1;
      return page([root("a-1", 1, `read${String(reads)}`)], null, NONE);
    });
    let writes = 0;
    rig.questions.answer("deleteSubtree", () => {
      writes += 1;
      return writes === 1 ? { outcome: "changed" } : DELETE_OK;
    });
    open(selectionOf(["a-1"], 1, { artifactId: "a-1" }), () => "Spec one");

    fireEvent.click(await confirmEnabled());
    await waitFor(() => expect(summaryCursors()).toEqual([null, null]));
    expect(onClose).not.toHaveBeenCalled();
    expect(onDeletedSelection).not.toHaveBeenCalled();

    fireEvent.click(await confirmEnabled());

    await waitFor(() => expect(onDeletedSelection).toHaveBeenCalledTimes(1));
    expect(deleteRequests().map((r) => [r.artifactId, r.subtreeToken])).toEqual(
      [
        ["a-1", "token-read1-a-1"],
        ["a-1", "token-read2-a-1"],
      ],
    );
    expect(deleteRequests()[0].actionId).not.toBe(deleteRequests()[1].actionId);
  });

  it("leaves every row alone when the computer refuses the delete", async () => {
    tiles.open(["a-1"]);
    rig.questions.answer("summarizeSubtrees", () =>
      page([root("a-1", 1, "p")], null, NONE),
    );
    rig.questions.answer("deleteSubtree", () => {
      const error = new HostRpcError({
        code: "FORBIDDEN",
        message: "not allowed",
        requestId: "refused-delete",
        method: "epic.index.deleteSubtree",
        fatalDetails: null,
      });
      markTargetAnswer(error);
      throw error;
    });
    open(selectionOf(["a-1"], 1, { artifactId: "a-1" }), () => "Spec one");

    fireEvent.click(await confirmEnabled());

    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    expect(onDeletedSelection).not.toHaveBeenCalled();
    expect(tiles.stateOf("a-1")).toEqual(TILES_UNTOUCHED);
  });

  it("does not apply a late success once the confirmation it was sent under has moved", async () => {
    tiles.open(["a-1"]);
    rig.questions.answer("summarizeSubtrees", () =>
      page([root("a-1", 1, "p")], null, NONE),
    );
    const held = rig.questions.holdNext("deleteSubtree");
    open(selectionOf(["a-1"], 1, { artifactId: "a-1" }), () => "Spec one");
    fireEvent.click(await confirmEnabled());
    await waitFor(() => expect(deleteRequests()).toHaveLength(1));

    moveConfirmation();
    act(() => held.release(DELETE_OK));
    await waitFor(() => expect(rig.queryClient.isMutating()).toBe(0));

    await waitFor(() =>
      expect(toasts.messages).toEqual([
        "Couldn't confirm all 1 selected artifacts were deleted. Check them and delete any that weren't.",
      ]),
    );
    expect(tiles.stateOf("a-1")).toEqual(TILES_UNTOUCHED);
    expect(onDeletedSelection).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });
});

describe("IndexedBulkDeleteDialog on a computer that does not serve the checked delete", () => {
  beforeEach(() => {
    act(() =>
      recordNegotiatedHostMethods(mockLocalHostEntry.hostId, LEGACY_COMPUTER),
    );
  });

  it("deletes the summary's outermost roots, not the rows that were selected, and closes the selection", async () => {
    tiles.open(["a-1", "a-2"]);
    rig.questions.answer("summarizeSubtrees", () =>
      page([root("a-1", 3, "p"), root("a-2", 2, "p")], null, NONE),
    );
    rig.questions.answer("deleteArtifact", { deleted: true });
    open(selectionOf(["row-1", "row-2", "row-3"], 5, null), NO_HELD_TITLE);

    fireEvent.click(await confirmEnabled());

    await waitFor(() => expect(onDeletedSelection).toHaveBeenCalledTimes(1));
    expect(legacyRequests()).toEqual([
      { epicId: EPIC_ID, artifactId: "a-1" },
      { epicId: EPIC_ID, artifactId: "a-2" },
    ]);
    expect(deleteRequests()).toHaveLength(0);
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(tiles.stateOf("a-1")).toEqual(TILES_AFTER_CHECKED_DELETE);
    expect(tiles.stateOf("a-2")).toEqual(TILES_AFTER_CHECKED_DELETE);
  });

  it("applies only the roots the computer deleted, and keeps the selection when one was not", async () => {
    tiles.open(["a-1", "a-2"]);
    rig.questions.answer("summarizeSubtrees", () =>
      page([root("a-1", 3, "p"), root("a-2", 2, "p")], null, NONE),
    );
    rig.questions.answer("deleteArtifact", (request) => ({
      deleted: request.artifactId === "a-1",
    }));
    open(selectionOf(["a-1", "a-2"], 5, null), NO_HELD_TITLE);

    fireEvent.click(await confirmEnabled());

    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    expect(onDeletedSelection).not.toHaveBeenCalled();
    expect(tiles.stateOf("a-1")).toEqual(TILES_AFTER_CHECKED_DELETE);
    expect(tiles.stateOf("a-2")).toEqual(TILES_UNTOUCHED);
    expect(deleteRequests()).toHaveLength(0);
  });

  it("sends no root that was still waiting for a slot once the selection was retired", async () => {
    tiles.open(["a-1"]);
    rig.questions.answer("summarizeSubtrees", () =>
      page(
        [
          root("a-1", 1, "p"),
          root("a-2", 1, "p"),
          root("a-3", 1, "p"),
          root("a-4", 1, "p"),
        ],
        null,
        NONE,
      ),
    );
    const holds = [1, 2, 3].map(() => rig.questions.holdNext("deleteArtifact"));
    open(selectionOf(["a-1", "a-2", "a-3", "a-4"], 4, null), NO_HELD_TITLE);
    fireEvent.click(await confirmEnabled());
    await waitFor(() => expect(legacyRequests()).toHaveLength(3));

    selection.current = false;
    act(() => {
      for (const hold of holds) hold.release({ deleted: true });
    });
    await waitFor(() => expect(rig.queryClient.isMutating()).toBe(0));

    expect(legacyRequests().map((r) => r.artifactId)).toEqual([
      "a-1",
      "a-2",
      "a-3",
    ]);
    expect(deleteRequests()).toHaveLength(0);
    expect(onDeletedSelection).not.toHaveBeenCalled();
    expect(tiles.stateOf("a-1")).toEqual(TILES_UNTOUCHED);
  });

  it("sends nothing, and closes, when the selection was retired before the press", async () => {
    rig.questions.answer("summarizeSubtrees", () =>
      page([root("a-1", 1, "p")], null, NONE),
    );
    open(selectionOf(["a-1"], 1, { artifactId: "a-1" }), () => "Spec one");
    const confirm = await confirmEnabled();

    selection.current = false;
    fireEvent.click(confirm);

    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    expect(legacyRequests()).toHaveLength(0);
    expect(deleteRequests()).toHaveLength(0);
    expect(onDeletedSelection).not.toHaveBeenCalled();
  });
});

describe("IndexedBulkDeleteDialog while the computer has not said which delete it serves", () => {
  it("keeps Delete disabled and sends nothing, then offers it once the computer says", async () => {
    resetNegotiatedManifests();
    rig.questions.answer("summarizeSubtrees", () =>
      page([root("a-1", 1, "p")], null, NONE),
    );
    rig.questions.answer("deleteArtifact", { deleted: true });
    open(selectionOf(["a-1"], 1, { artifactId: "a-1" }), () => "Spec one");
    await waitFor(() => expect(summaryCursors()).toEqual([null]));
    await waitFor(() => expect(rig.queryClient.isFetching()).toBe(0));

    expect(isDisabled(await confirmButton())).toBe(true);
    fireEvent.click(await confirmButton());
    expect(legacyRequests()).toHaveLength(0);
    expect(deleteRequests()).toHaveLength(0);

    act(() =>
      recordNegotiatedHostMethods(mockLocalHostEntry.hostId, LEGACY_COMPUTER),
    );

    await confirmEnabled();
  });
});

describe("IndexedBulkDeleteDialog when the summary cannot be completed", () => {
  it("shows no counts, keeps Delete disabled and asks no more when a later page is too large", async () => {
    rig.questions.answer("summarizeSubtrees", (request) =>
      request.cursor === null
        ? page([root("a-1", 1, "p1")], "cursor-1", { ...NONE, ticket: 4 })
        : { kind: "unavailable", reason: "entryTooLarge" },
    );
    open(THREE_ROOTS, NO_HELD_TITLE);

    await waitFor(() => expect(summaryCursors()).toEqual([null, "cursor-1"]));
    await waitFor(() => expect(rig.queryClient.isFetching()).toBe(0));

    const shown = await dialog();
    expect(within(shown).queryByText(/\d+ tickets?/)).toBeNull();
    expect(isDisabled(await confirmButton())).toBe(true);
    fireEvent.click(await confirmButton());
    expect(deleteRequests()).toHaveLength(0);
    expect(summaryCursors()).toEqual([null, "cursor-1"]);
  });
});

describe("IndexedBulkDeleteDialog when a delete outlives its summary", () => {
  it("lets a late success of the old confirmation change nothing once the new summary was refused as too large, and reads nothing again", async () => {
    tiles.open(["a-1"]);
    let reads = 0;
    rig.questions.answer("summarizeSubtrees", () => {
      reads += 1;
      return reads === 1
        ? page([root("a-1", 1, "p")], null, NONE)
        : { kind: "unavailable", reason: "entryTooLarge" };
    });
    const held = rig.questions.holdNext("deleteSubtree");
    open(selectionOf(["a-1"], 1, { artifactId: "a-1" }), () => "Spec one");
    fireEvent.click(await confirmEnabled());
    await waitFor(() => expect(deleteRequests()).toHaveLength(1));

    moveConfirmation();
    await waitFor(() => expect(summaryCursors()).toEqual([null, null]));
    await waitFor(() => expect(rig.queryClient.isFetching()).toBe(0));
    act(() => held.release(DELETE_OK));
    await waitFor(() => expect(rig.queryClient.isMutating()).toBe(0));
    await waitFor(() => expect(rig.queryClient.isFetching()).toBe(0));

    expect(summaryCursors()).toEqual([null, null]);
    expect(isDisabled(await confirmButton())).toBe(true);
    expect(tiles.stateOf("a-1")).toEqual(TILES_UNTOUCHED);
    expect(onDeletedSelection).not.toHaveBeenCalled();
    expect(deleteRequests()).toHaveLength(1);
  });
});

describe("IndexedBulkDeleteDialog once the sign-in the delete was pressed on has ended", () => {
  it("says nothing and applies nothing when the held reply lands after the account changed and its notice no longer shows", async () => {
    tiles.open(["a-1"]);
    const account = { signedIn: true, noticeShows: true };
    vi.spyOn(writePressModule, "useWritePress").mockImplementation(
      () => () => ({
        signIn: { isCurrent: () => account.signedIn },
        notice: { shows: () => account.noticeShows, hold: () => undefined },
        legs: new PressLegs(),
      }),
    );
    rig.questions.answer("summarizeSubtrees", () =>
      page([root("a-1", 1, "p")], null, NONE),
    );
    const held = rig.questions.holdNext("deleteSubtree");
    open(selectionOf(["a-1"], 1, { artifactId: "a-1" }), () => "Spec one");
    fireEvent.click(await confirmEnabled());
    await waitFor(() => expect(deleteRequests()).toHaveLength(1));

    account.signedIn = false;
    account.noticeShows = false;
    act(() => held.release(DELETE_OK));
    await waitFor(() => expect(rig.queryClient.isMutating()).toBe(0));
    await waitFor(() => expect(rig.queryClient.isFetching()).toBe(0));

    expect(toasts.messages).toEqual([]);
    expect(tiles.stateOf("a-1")).toEqual(TILES_UNTOUCHED);
    expect(onDeletedSelection).not.toHaveBeenCalled();
  });
});

describe("IndexedBulkDeleteDialog when one root covers several selected rows", () => {
  it.each([{ outcome: "changed" as const }, { outcome: "withheld" as const }])(
    "reports a $outcome root of two selected rows with the batch failure copy",
    async (reply) => {
      rig.questions.answer("summarizeSubtrees", () =>
        page([root("a-1", 2, "p")], null, NONE),
      );
      rig.questions.answer("deleteSubtree", reply);
      open(selectionOf(["a-1"], 2, null), NO_HELD_TITLE);

      fireEvent.click(await confirmEnabled());

      await waitFor(() =>
        expect(toasts.messages).toEqual([
          "Couldn't delete any of the 2 selected artifacts.",
        ]),
      );
    },
  );
});

describe("IndexedBulkDeleteDialog when the only selected artifact is gone by the terminal summary", () => {
  it("keeps the generic title its pin gives, and confirms with nothing sent", async () => {
    rig.questions.answer("summarizeSubtrees", () => ({
      kind: "answer",
      subtrees: [],
      notLive: ["a-1"],
      selectedByKind: NONE,
      descendantsByKind: NONE,
      nextCursor: null,
    }));
    open(selectionOf(["a-1"], 1, { artifactId: "a-1" }), NO_HELD_TITLE);

    expect(
      await within(await dialog()).findByText("Delete selected item?"),
    ).toBeTruthy();
    await waitFor(() => expect(summaryCursors()).toEqual([null]));
    await waitFor(() => expect(rig.queryClient.isFetching()).toBe(0));
    expect(
      within(await dialog()).getByText("Delete selected item?"),
    ).toBeTruthy();

    fireEvent.click(await confirmEnabled());

    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    expect(deleteRequests()).toHaveLength(0);
  });
});

describe("IndexedBulkDeleteDialog naming a single selected artifact", () => {
  const SINGLE = selectionOf(["a-1"], 1, { artifactId: "a-1" });

  beforeEach(() => {
    rig.questions.answer("summarizeSubtrees", () =>
      page([root("a-1", 1, "p")], null, NONE),
    );
  });

  it("names the artifact by the title the selection already holds, and pins nothing", async () => {
    open(SINGLE, () => "Held title");

    expect(
      within(await dialog()).getByText('Delete "Held title"?'),
    ).toBeTruthy();
    await confirmEnabled();
    expect(rig.lane.session.sentOfKind("pin")).toHaveLength(0);
  });

  it("names the artifact by its pinned row once the lane answers the pin", async () => {
    rig.lane.upsert([entryOf("a-1", { kind: "spec", title: "Spec one" })]);
    open(SINGLE, NO_HELD_TITLE);

    expect(
      await within(await dialog()).findByText('Delete "Spec one"?'),
    ).toBeTruthy();
    await confirmEnabled();
    expect(rig.lane.session.sentOfKind("pin")).toHaveLength(1);
  });

  it("keeps Delete disabled while the pin has no answer", async () => {
    function OnPublishedIndex(props: { readonly drawn: boolean }) {
      const published = useArtifactIndexSession() !== null;
      return props.drawn ? (
        <Harness snapshot={SINGLE} readHeldTitle={NO_HELD_TITLE} />
      ) : (
        <output data-testid="index-published" data-published={published} />
      );
    }
    const view = render(<OnPublishedIndex drawn={false} />, {
      wrapper: rig.Wrapper,
    });
    await waitFor(() =>
      expect(
        screen.getByTestId("index-published").getAttribute("data-published"),
      ).toBe("true"),
    );
    // From here the lane holds what the client sends, the pin included.
    rig.lane.mode = "queued";
    view.rerender(<OnPublishedIndex drawn />);

    expect(
      within(await dialog()).getByText("Delete 1 selected artifact?"),
    ).toBeTruthy();
    await waitFor(() =>
      expect(rig.lane.session.sentOfKind("pin")).toHaveLength(1),
    );
    await waitFor(() => expect(summaryCursors()).toEqual([null]));
    await waitFor(() => expect(rig.queryClient.isFetching()).toBe(0));
    expect(isDisabled(await confirmButton())).toBe(true);
    fireEvent.click(await confirmButton());
    expect(deleteRequests()).toHaveLength(0);

    act(() => rig.lane.flush());
    await confirmEnabled();
  });

  it("falls back to a general title once the artifact is no longer in the index", async () => {
    open(SINGLE, NO_HELD_TITLE);

    expect(
      await within(await dialog()).findByText("Delete selected item?"),
    ).toBeTruthy();
    expect(rig.lane.session.sentOfKind("pin")).toHaveLength(1);
  });

  it("waits for the summary to say which artifact a position-only selection is before it pins or names one", async () => {
    rig.lane.upsert([entryOf("a-1", { kind: "spec", title: "Spec one" })]);
    const held = rig.questions.holdNext("summarizeSubtrees");
    const position = { kind: "root" } as const;
    const snapshot: IndexedDeleteSelection = {
      selection: { positions: [position], include: [], exclude: [] },
      selectedCount: 1,
      onlySelected: { position },
    };
    open(snapshot, NO_HELD_TITLE);
    await waitFor(() =>
      expect(rig.questions.requests("summarizeSubtrees")).toEqual([
        { epicId: EPIC_ID, selection: snapshot.selection, cursor: null },
      ]),
    );

    expect(
      within(await dialog()).getByText("Delete 1 selected artifact?"),
    ).toBeTruthy();
    expect(isDisabled(await confirmButton())).toBe(true);
    expect(rig.lane.session.sentOfKind("pin")).toHaveLength(0);

    act(() => held.release(page([root("a-1", 1, "p")], null, NONE)));

    expect(
      await within(await dialog()).findByText('Delete "Spec one"?'),
    ).toBeTruthy();
    await confirmEnabled();
    expect(rig.lane.session.sentOfKind("pin")).toHaveLength(1);
  });

  it("keeps Delete disabled with a complete summary until the lane answers the artifact's pin", async () => {
    rig.lane.upsert([entryOf("a-1", { kind: "spec", title: "Spec one" })]);
    const opened = renderHook(() => useArtifactIndexSession(), {
      wrapper: rig.Wrapper,
    });
    await waitFor(() => expect(opened.result.current).not.toBeNull());
    await waitFor(() => expect(rig.lane.sessions).toHaveLength(1));
    act(() => rig.lane.session.hold());
    open(SINGLE, NO_HELD_TITLE);
    await waitFor(() =>
      expect(rig.lane.session.sentOfKind("pin")).toHaveLength(1),
    );
    await waitFor(() => expect(summaryCursors()).toEqual([null]));
    await waitFor(() => expect(rig.queryClient.isFetching()).toBe(0));

    expect(isDisabled(await confirmButton())).toBe(true);
    fireEvent.click(await confirmButton());
    expect(deleteRequests()).toHaveLength(0);

    act(() => rig.lane.session.resume());

    expect(
      await within(await dialog()).findByText('Delete "Spec one"?'),
    ).toBeTruthy();
    await confirmEnabled();
  });
});
