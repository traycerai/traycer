/**
 * A Delete confirmation that outlives the index's standing: while the index is
 * held it stays drawn and disabled, and once it stands again it is a fresh
 * opening, confirmed from a new read. Both the row's dialog and the
 * selection's are opened from the real Artifacts section on a task read
 * through the index lane.
 */
import {
  act,
  cleanup,
  fireEvent,
  screen,
  waitFor,
  within,
  render,
} from "@testing-library/react";
import { useLayoutEffect, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  entryOf,
  markerOf,
} from "@traycer-clients/shared/epic-lanes/__testing__/epic-index-fixtures";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import {
  recordNegotiatedHostMethods,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { DEFAULT_TRANSPORT_RETRY_POLICY } from "@traycer-clients/shared/host-transport/retrying-messenger";
import { ArtifactIndexSelectionProvider } from "@/components/epic-canvas/sidebar/artifact-index-selection-provider";
import {
  useArtifactIndexSelection,
  useSidebarArtifactIndexTree,
  type LaneSelection,
  type SidebarIndexTree,
} from "@/components/epic-canvas/sidebar/artifact-index-selection-context";
import { ArtifactIndexTreePanelBody } from "@/components/epic-canvas/sidebar/artifact-index-tree-panel";
import {
  isDisabled,
  loseStanding,
  NO_DESCENDANTS,
  pickRowMenuItem,
  regainStanding,
  renderArtifactsSection,
  resetArtifactsSectionStores,
  rowEntry,
  summaryOfRows,
} from "@/components/epic-canvas/sidebar/test-support/index-lane-artifacts-section";
import {
  TILES_AFTER_CHECKED_DELETE,
  TILES_UNTOUCHED,
  twoTabArtifactTiles,
} from "@/components/epic-canvas/sidebar/test-support/open-artifact-tiles-in-two-tabs";
import {
  createAttestedIndexLaneRig,
  disposeIndexLaneRig,
  type IndexLaneRig,
} from "@/lib/host/test-support/index-lane-session-rig";
import { getEpicSessionController } from "@/lib/registries/epic-session-controller";
import type { ArtifactIndexSession } from "@/stores/epics/artifact-index/artifact-index-session";
import { useArtifactIndexDisplaySession } from "@/stores/epics/artifact-index/artifact-index-session-context";
import { indexPinOf } from "@/stores/epics/artifact-index/artifact-index-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { usePanelHeaderMenuStore } from "@/stores/epics/panel-header-menu-store";
import { EPIC_INDEX_DELETE_RECEIPT_RETENTION_MS } from "@traycer/protocol/host/epic/index-delete";
import type { EpicIndexSummarizeSubtreesRequest } from "@traycer/protocol/host/epic/index-questions";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";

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

const EPIC_ID = "epic-fresh-delete";
const TAB_ID = "tab-fresh-delete";
const tiles = twoTabArtifactTiles(EPIC_ID, TAB_ID, "tab-fresh-delete-other");

/** What a computer that serves the checked delete negotiated. */
const CHECKED_COMPUTER = ["epic.index.deleteSubtree", "epic.deleteArtifact"];
/** What a computer that serves only the unchecked delete negotiated. */
const LEGACY_COMPUTER = ["epic.deleteArtifact"];

const DELETE_OK = {
  outcome: "deleted",
  descendantsByKind: NO_DESCENDANTS,
} as const;
let rig: IndexLaneRig;
let task: OpenEpicStoreHandle | null = null;
/** What the next summary says: each read can give other counts and tokens. */
const computer = { read: "r1", tickets: 2 };

function summaryOf(request: EpicIndexSummarizeSubtreesRequest) {
  return summaryOfRows(rig, request, computer.read, computer.tickets);
}

/** The same summary from a computer that has already seen `gone` deleted. */
function summaryWithout(
  request: EpicIndexSummarizeSubtreesRequest,
  gone: readonly string[],
) {
  const { include } = request.selection;
  const live = {
    ...request,
    selection: {
      ...request.selection,
      include: include.filter((id) => !gone.includes(id)),
    },
  };
  return { ...summaryOf(live), notLive: [...gone] };
}

/**
 * The outermost live rows a selection reaches through the root level, the
 * level of a-1's child c-1, and its picks.
 */
function summaryOfLevels(request: EpicIndexSummarizeSubtreesRequest) {
  const { positions, include, exclude } = request.selection;
  const reaches = (id: string, level: "root" | "artifact"): boolean =>
    rig.lane.entry(id) !== undefined &&
    (include.includes(id) ||
      (positions.some(({ kind }) => kind === level) && !exclude.includes(id)));
  const roots = ["a-1", "a-2", "a-3"].filter((id) => reaches(id, "root"));
  if (!roots.includes("a-1") && reaches("c-1", "artifact")) roots.push("c-1");
  return summaryOf({
    ...request,
    selection: { positions: [], include: roots, exclude: [] },
  });
}

/** The task's own store, for the access the person holds on it. */
function keepTask(handle: OpenEpicStoreHandle | null): void {
  task = handle;
}

function setRole(role: "editor" | null): void {
  const handle = task;
  if (handle === null) throw new Error("the task has not opened");
  act(() =>
    handle.store.setState({
      permissionRole: role,
      confirmedPermissionRole: role,
    }),
  );
}

function renderSection(): void {
  renderArtifactsSection({
    rig,
    epicId: EPIC_ID,
    tabId: TAB_ID,
    onTask: keepTask,
  });
}

function dialog(): HTMLElement {
  return screen.getByRole("dialog");
}

function confirmButton(): HTMLElement {
  return within(dialog()).getByTestId("confirm-action");
}

async function confirmEnabled(): Promise<HTMLElement> {
  await waitFor(() => expect(isDisabled(confirmButton())).toBe(false));
  return confirmButton();
}

/** The index stands again, and the lane holds back every pin answer. */
function regainStandingWithPinsWithheld(): void {
  act(() => {
    rig.lane.setIndexConfirmed(true);
    rig.lane.session.hold();
  });
}

function indexSession(): ArtifactIndexSession {
  const { artifactIndexDisplaySession: session } =
    getEpicSessionController().readTabSnapshot(EPIC_ID, TAB_ID);
  if (session === null) throw new Error("expected the index session");
  return session;
}

function pinAnswered(id: string): boolean {
  return indexSession().pinAnswerConfirmed(id);
}

/** Holds back frames of only these `kinds`. Returns their release. */
function withholdFrames(
  kinds: readonly ("pins" | "levelsChanged")[],
): () => void {
  const lane = rig.lane.session;
  const deliver = lane.deliver.bind(lane);
  const withheld: Parameters<typeof deliver>[0][] = [];
  const spy = vi.spyOn(lane, "deliver").mockImplementation((frame) => {
    if (kinds.some((kind) => kind === frame.kind)) withheld.push(frame);
    else deliver(frame);
  });
  return () => {
    spy.mockRestore();
    for (const frame of withheld) deliver(frame);
  };
}

/** The row the pin last carried, answered in this confirmation or before it. */
function pinHeard(id: string): unknown {
  const answer = indexPinOf(indexSession().store.getState(), id)?.answer;
  return answer?.state === "live" ? answer.row.artifact : null;
}

/** a-1 is deleted. Any other root has changed the first time it is asked for. */
function deleteOnlySpecOneAtFirst(): void {
  const asked = new Set<string>();
  rig.questions.answer("deleteSubtree", ({ artifactId }) => {
    const again = asked.has(artifactId);
    asked.add(artifactId);
    return artifactId === "a-1" || again ? DELETE_OK : { outcome: "changed" };
  });
}

function shows(text: RegExp): boolean {
  return within(dialog()).queryByText(text) !== null;
}

function deleteRequests() {
  return rig.questions.requests("deleteSubtree");
}

function legacyRequests() {
  return rig.questions.requests("deleteArtifact");
}

function sentTokens(): string[] {
  return deleteRequests().map((request) => request.subtreeToken);
}

function sentIds(): string[] {
  return deleteRequests().map((request) => request.artifactId);
}

function legacyIds(): string[] {
  return legacyRequests().map((request) => request.artifactId);
}

function expectNothingSent(): void {
  expect(deleteRequests()).toEqual([]);
  expect(legacyRequests()).toEqual([]);
}

function selectedCount(): string | null {
  return screen.getByTestId("epic-sidebar-artifact-selection-count")
    .textContent;
}

function isPicked(id: string): boolean {
  const box = screen.getByTestId(`epic-sidebar-select-${id}`);
  if (!(box instanceof HTMLInputElement)) throw new Error("not a checkbox");
  return box.checked;
}

/** The sidebar's selection keeps a-3 alone, still in selection mode. */
function expectOnlySpecThreePicked(): void {
  expect(selectedCount()).toBe("1 selected");
  expect(isPicked("a-1")).toBe(false);
  expect(isPicked("a-3")).toBe(true);
}

async function openRowDialog(): Promise<void> {
  renderSection();
  await pickRowMenuItem("Spec one", "epic-sidebar-delete-a-1");
  await screen.findByRole("dialog");
}

async function enterSelectionMode(): Promise<void> {
  renderSection();
  await screen.findByTestId("epic-sidebar-more-artifacts");
  await startSelecting();
}

async function startSelecting(): Promise<void> {
  act(() => {
    usePanelHeaderMenuStore
      .getState()
      .setMenuOpen(TAB_ID, "artifacts", "more", true);
  });
  fireEvent.click(await screen.findByText("Select artifacts"));
}

async function toggleAndPressDelete(ids: readonly string[]): Promise<void> {
  for (const id of ids) {
    fireEvent.click(await screen.findByTestId(`epic-sidebar-select-${id}`));
  }
  fireEvent.click(screen.getByTestId("epic-sidebar-delete-selected-artifacts"));
  await screen.findByRole("dialog");
}

async function openBulkDialog(ids: readonly string[]): Promise<void> {
  await enterSelectionMode();
  await toggleAndPressDelete(ids);
}

async function expandRow(id: string): Promise<void> {
  const row = await screen.findByTestId(`epic-sidebar-item-${id}`);
  const chevron = row.querySelector<HTMLElement>("span.cursor-pointer");
  if (chevron === null) throw new Error("the row has no expansion control");
  fireEvent.click(chevron);
}

/** The dialog for the root level selected whole, with `id` left out of it. */
async function openRootLevelDialogWithout(id: string): Promise<void> {
  await enterSelectionMode();
  fireEvent.click(await screen.findByText("Select all"));
  await toggleAndPressDelete([id]);
}

beforeEach(() => {
  resetArtifactsSectionStores(TAB_ID);
  toasts.messages.length = 0;
  task = null;
  computer.read = "r1";
  computer.tickets = 2;
  rig = createAttestedIndexLaneRig({ epicId: EPIC_ID, tabId: TAB_ID });
  recordNegotiatedHostMethods(mockLocalHostEntry.hostId, CHECKED_COMPUTER);
  rig.lane.upsert(["a-1", "a-2", "a-3"].map((id) => rowEntry(id, 1)));
  rig.questions.answer("summarizeSubtrees", summaryOf);
  rig.questions.answer("deleteSubtree", DELETE_OK);
  rig.questions.answer("deleteArtifact", { deleted: true });
});

afterEach(() => {
  resetNegotiatedManifests();
  cleanup();
  disposeIndexLaneRig();
  vi.restoreAllMocks();
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
});

describe("an artifact row's Delete dialog across a loss of the index's standing", () => {
  it("draws the old counts disabled while held, drops them on return, and sends only the token read afterwards", async () => {
    await openRowDialog();
    await confirmEnabled();
    expect(shows(/2 tickets/)).toBe(true);

    loseStanding(rig);
    act(() =>
      rig.lane.upsert([
        entryOf("a-1", { kind: "spec", title: "Renamed one" }),
        entryOf("c-1", { kind: "ticket", parentId: "a-1" }),
      ]),
    );

    expect(shows(/^Delete spec "Spec one"\?$/)).toBe(true);
    expect(shows(/2 tickets/)).toBe(true);
    expect(isDisabled(confirmButton())).toBe(true);
    fireEvent.click(confirmButton());
    expectNothingSent();

    const next = rig.questions.holdNext("summarizeSubtrees");
    regainStanding(rig);
    const request = await next.requested;

    expect(shows(/2 tickets/)).toBe(false);
    expect(isDisabled(confirmButton())).toBe(true);
    fireEvent.click(confirmButton());
    expectNothingSent();

    computer.read = "r2";
    computer.tickets = 3;
    act(() => next.release(summaryOf(request)));
    await confirmEnabled();
    await waitFor(() =>
      expect(shows(/^Delete spec "Renamed one"\?$/)).toBe(true),
    );
    expect(shows(/3 tickets/)).toBe(true);

    fireEvent.click(confirmButton());

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(sentTokens()).toEqual(["token-r2-a-1"]);
  });

  it("ignores a summary asked before the loss and answered after the return", async () => {
    const before = rig.questions.holdNext("summarizeSubtrees");
    await openRowDialog();
    const oldRequest = await before.requested;

    loseStanding(rig);
    const after = rig.questions.holdNext("summarizeSubtrees");
    regainStanding(rig);
    const newRequest = await after.requested;

    await act(async () => {
      before.release(summaryOf(oldRequest));
      await Promise.resolve();
    });
    // Only the later read is still out.
    await waitFor(() => expect(rig.queryClient.isFetching()).toBe(1));
    expect(shows(/2 tickets/)).toBe(false);
    expect(isDisabled(confirmButton())).toBe(true);
    fireEvent.click(confirmButton());
    expectNothingSent();

    computer.read = "r2";
    computer.tickets = 3;
    act(() => after.release(summaryOf(newRequest)));
    await confirmEnabled();
    expect(shows(/3 tickets/)).toBe(true);
    fireEvent.click(confirmButton());

    await waitFor(() => expect(sentTokens()).toEqual(["token-r2-a-1"]));
  });

  it.each([
    {
      route: "checked",
      methods: CHECKED_COMPUTER,
      sent: sentTokens,
      expected: ["token-r2-a-1"],
    },
    {
      route: "unchecked",
      methods: LEGACY_COMPUTER,
      sent: legacyIds,
      expected: ["a-1"],
    },
  ])(
    "enables and sends on the fresh summary while the row's pin has no answer ($route delete)",
    async ({ methods, sent, expected }) => {
      act(() =>
        recordNegotiatedHostMethods(mockLocalHostEntry.hostId, methods),
      );
      await openRowDialog();
      await confirmEnabled();
      loseStanding(rig);
      const next = rig.questions.holdNext("summarizeSubtrees");
      regainStandingWithPinsWithheld();
      const request = await next.requested;
      expect(isDisabled(confirmButton())).toBe(true);

      computer.read = "r2";
      computer.tickets = 3;
      act(() => next.release(summaryOf(request)));
      await confirmEnabled();
      expect(shows(/3 tickets/)).toBe(true);
      expect(shows(/^Delete selected item\?$/)).toBe(true);
      expect(pinAnswered("a-1")).toBe(false);
      fireEvent.click(confirmButton());

      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      expect(sent()).toEqual(expected);
    },
  );

  it("keeps Delete disabled with the row's pin answered until the fresh summary is in", async () => {
    await openRowDialog();
    await confirmEnabled();
    loseStanding(rig);
    const next = rig.questions.holdNext("summarizeSubtrees");

    regainStanding(rig);
    const request = await next.requested;
    await waitFor(() => expect(pinAnswered("a-1")).toBe(true));

    expect(isDisabled(confirmButton())).toBe(true);
    fireEvent.click(confirmButton());
    expectNothingSent();

    act(() => next.release(summaryOf(request)));
    await confirmEnabled();
  });

  const REPLACED = [
    { as: "another kind", kind: "ticket" as const, createdAt: 1 },
    { as: "another creation", kind: "spec" as const, createdAt: 2 },
  ];

  it.each(REPLACED)(
    "closes, sending nothing, when the row comes back as $as",
    async ({ kind, createdAt }) => {
      await openRowDialog();
      await confirmEnabled();
      loseStanding(rig);

      act(() => {
        rig.lane.remove([markerOf("a-1")]);
        rig.lane.upsert([
          entryOf("a-1", { kind, title: "Replacement", createdAt }),
        ]);
      });
      regainStanding(rig);

      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      expectNothingSent();
    },
  );

  it.each(REPLACED)(
    "does not take a pin from the hold for an answer, and closes once the present confirmation answers the row is $as",
    async ({ kind, createdAt }) => {
      await openRowDialog();
      await confirmEnabled();
      loseStanding(rig);
      act(() => {
        rig.lane.remove([markerOf("a-1")]);
        rig.lane.upsert([
          entryOf("a-1", { kind, title: "Replacement", createdAt }),
        ]);
      });

      regainStandingWithPinsWithheld();
      await confirmEnabled();
      expect(pinHeard("a-1")).toMatchObject({ kind, createdAt });
      expect(pinAnswered("a-1")).toBe(false);
      expect(shows(/^Delete selected item\?$/)).toBe(true);

      act(() => rig.lane.session.resume());

      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      expectNothingSent();
    },
  );

  it("closes when the fresh summary finds the row gone before its pin is answered", async () => {
    await openRowDialog();
    await confirmEnabled();
    loseStanding(rig);
    const next = rig.questions.holdNext("summarizeSubtrees");
    regainStandingWithPinsWithheld();
    const request = await next.requested;
    expect(screen.queryByRole("dialog")).not.toBeNull();

    act(() => next.release(summaryWithout(request, ["a-1"])));

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expectNothingSent();
  });

  it("stays open when the row was deleted and restored as the same artifact, and sends only the fresh token", async () => {
    await openRowDialog();
    await confirmEnabled();
    const opened = dialog();
    loseStanding(rig);
    act(() => {
      rig.lane.remove([markerOf("a-1")]);
      rig.lane.upsert([rowEntry("a-1", 1)]);
    });
    computer.read = "r2";

    regainStanding(rig);
    fireEvent.click(await confirmEnabled());

    expect(dialog()).toBe(opened);
    await waitFor(() => expect(sentTokens()).toEqual(["token-r2-a-1"]));
  });

  it("says it couldn't delete when the delete is withheld, applies nothing, and sends a new action on a second press", async () => {
    tiles.open(["a-1"]);
    let writes = 0;
    rig.questions.answer("deleteSubtree", () => {
      writes += 1;
      return writes === 1 ? { outcome: "withheld" } : DELETE_OK;
    });
    await openRowDialog();
    fireEvent.click(await confirmEnabled());

    await waitFor(() =>
      expect(toasts.messages).toEqual(["Couldn't delete artifact."]),
    );
    expect(screen.queryByRole("dialog")).not.toBeNull();
    expect(tiles.stateOf("a-1")).toEqual(TILES_UNTOUCHED);

    fireEvent.click(await confirmEnabled());

    await waitFor(() => expect(deleteRequests()).toHaveLength(2));
    const [first, second] = deleteRequests();
    expect(second.actionId).not.toBe(first.actionId);
  });

  it("is disabled while the edit grant is unanswered, and enabled again when they can edit", async () => {
    await openRowDialog();
    await confirmEnabled();

    setRole(null);

    expect(isDisabled(confirmButton())).toBe(true);
    fireEvent.click(confirmButton());
    expectNothingSent();

    setRole("editor");

    await confirmEnabled();
  });

  it("asks no further once the role drops while a delete is pending, and settles", async () => {
    const wait = Promise.withResolvers<void>();
    const sleep = vi
      .spyOn(DEFAULT_TRANSPORT_RETRY_POLICY, "sleep")
      .mockReturnValue(wait.promise);
    rig.questions.answer("deleteSubtree", { outcome: "pending" });
    await openRowDialog();
    fireEvent.click(await confirmEnabled());
    await waitFor(() => expect(sleep).toHaveBeenCalledTimes(1));
    expect(deleteRequests()).toHaveLength(1);
    expect(rig.queryClient.isMutating()).toBe(1);

    setRole(null);
    await act(async () => {
      wait.resolve();
      await wait.promise;
    });

    await waitFor(() => expect(rig.queryClient.isMutating()).toBe(0));
    expect(deleteRequests()).toHaveLength(1);
  });
});

describe("the selection's Delete dialog across a loss of the index's standing", () => {
  it("draws the old counts disabled while held, drops them on return, and sends only the tokens read afterwards", async () => {
    await openBulkDialog(["a-1", "a-3"]);
    await confirmEnabled();
    expect(shows(/2 tickets/)).toBe(true);

    loseStanding(rig);
    act(() =>
      rig.lane.upsert([entryOf("c-1", { kind: "ticket", parentId: "a-1" })]),
    );

    expect(shows(/2 tickets/)).toBe(true);
    expect(isDisabled(confirmButton())).toBe(true);
    fireEvent.click(confirmButton());
    expectNothingSent();

    const next = rig.questions.holdNext("summarizeSubtrees");
    regainStanding(rig);
    const request = await next.requested;

    expect(shows(/2 tickets/)).toBe(false);
    expect(isDisabled(confirmButton())).toBe(true);
    fireEvent.click(confirmButton());
    expectNothingSent();

    computer.read = "r2";
    computer.tickets = 3;
    act(() => next.release(summaryOf(request)));
    await confirmEnabled();
    expect(shows(/3 tickets/)).toBe(true);

    fireEvent.click(confirmButton());

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(sentTokens()).toEqual(["token-r2-a-1", "token-r2-a-3"]);
  });

  it.each([
    {
      ended: "came back as another creation",
      change: () => {
        rig.lane.remove([markerOf("a-1")]);
        rig.lane.upsert([rowEntry("a-1", 2)]);
      },
    },
    {
      ended: "is gone",
      change: () => rig.lane.remove([markerOf("a-1")]),
    },
  ])(
    "shows the reduced set and sends only the other root when a picked root $ended",
    async ({ change }) => {
      // One ticket under each live root, so the count says which set is drawn.
      rig.questions.answer("summarizeSubtrees", (request) => {
        computer.tickets = request.selection.include.filter(
          (id) => rig.lane.entry(id) !== undefined,
        ).length;
        return summaryOf(request);
      });
      await openBulkDialog(["a-1", "a-3"]);
      await confirmEnabled();
      expect(shows(/^Delete 2 selected artifacts\?$/)).toBe(true);
      expect(shows(/2 tickets/)).toBe(true);
      loseStanding(rig);
      act(() => {
        change();
        rig.lane.upsert([
          entryOf("a-3", { kind: "spec", title: "Renamed three" }),
        ]);
      });
      computer.read = "r2";
      expect(shows(/^Delete 2 selected artifacts\?$/)).toBe(true);
      expect(shows(/2 tickets/)).toBe(true);
      expect(isDisabled(confirmButton())).toBe(true);

      regainStanding(rig);

      await waitFor(() =>
        expect(shows(/^Delete "Renamed three"\?$/)).toBe(true),
      );
      await confirmEnabled();
      expect(shows(/1 ticket/)).toBe(true);
      fireEvent.click(await confirmEnabled());
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      expect(deleteRequests().map((request) => request.artifactId)).toEqual([
        "a-3",
      ]);
      expect(sentTokens()).toEqual(["token-r2-a-3"]);
      expect(legacyRequests()).toEqual([]);
    },
  );

  it("leaves a root that is another creation out of the next summary it asks for", async () => {
    await openBulkDialog(["a-1", "a-3"]);
    await confirmEnabled();
    loseStanding(rig);
    act(() => {
      rig.lane.remove([markerOf("a-1")]);
      rig.lane.upsert([rowEntry("a-1", 2)]);
    });
    computer.read = "r2";

    regainStanding(rig);

    await waitFor(() => expect(summarizedIds().at(-1)).toEqual(["a-3"]));
  });

  it.each([
    {
      ended: "gone",
      change: () => rig.lane.remove([markerOf("a-1"), markerOf("a-3")]),
    },
    {
      ended: "replaced",
      change: () => {
        rig.lane.remove([markerOf("a-1"), markerOf("a-3")]);
        rig.lane.upsert([rowEntry("a-1", 2), rowEntry("a-3", 2)]);
      },
    },
    {
      ended: "one gone and one replaced",
      change: () => {
        rig.lane.remove([markerOf("a-1"), markerOf("a-3")]);
        rig.lane.upsert([rowEntry("a-3", 2)]);
      },
    },
  ])(
    "closes, sending nothing, when every picked root is $ended",
    async ({ change }) => {
      await openBulkDialog(["a-1", "a-3"]);
      await confirmEnabled();
      loseStanding(rig);
      act(change);

      regainStanding(rig);

      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      expectNothingSent();
    },
  );

  it("reads again after a root is not live and another changed, and sends a new action for the one left", async () => {
    let writes = 0;
    rig.questions.answer("deleteSubtree", (request) => {
      writes += 1;
      if (writes > 2) return DELETE_OK;
      if (request.artifactId === "a-3") return { outcome: "changed" };
      rig.lane.remove([markerOf("a-1")]);
      return { outcome: "notLive" };
    });
    await openBulkDialog(["a-1", "a-3"]);
    const confirm = await confirmEnabled();
    computer.read = "r2";

    fireEvent.click(confirm);
    // The first press was answered, and the dialog read the selection again.
    await waitFor(() =>
      expect(rig.questions.requests("summarizeSubtrees")).toHaveLength(2),
    );
    fireEvent.click(await confirmEnabled());

    await waitFor(() => expect(deleteRequests()).toHaveLength(3));
    const [, changed, again] = deleteRequests();
    expect(again.artifactId).toBe("a-3");
    expect(again.subtreeToken).toBe("token-r2-a-3");
    expect(again.actionId).not.toBe(changed.actionId);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(deleteRequests()).toHaveLength(3);
  });

  it("drops roots the delete finds not live from the sidebar selection, with no notice and no tile touched", async () => {
    tiles.open(["a-1", "a-3"]);
    rig.questions.answer("deleteSubtree", { outcome: "notLive" });
    await openBulkDialog(["a-1", "a-3"]);

    fireEvent.click(await confirmEnabled());

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(deleteRequests()).toHaveLength(2);
    expect(toasts.messages).toEqual([]);
    expect(selectedCount()).toBe("0 selected");
    expect(tiles.stateOf("a-1")).toEqual(TILES_UNTOUCHED);
    expect(tiles.stateOf("a-3")).toEqual(TILES_UNTOUCHED);
  });

  it("removes a replaced root from the sidebar selection and draws its replacement unselected", async () => {
    await openBulkDialog(["a-1", "a-3"]);
    await confirmEnabled();
    loseStanding(rig);
    act(() => {
      rig.lane.remove([markerOf("a-1")]);
      rig.lane.upsert([
        entryOf("a-1", { kind: "spec", title: "Replacement", createdAt: 2 }),
      ]);
    });

    regainStanding(rig);

    await screen.findByText("Replacement");
    await waitFor(() => expect(selectedCount()).toBe("1 selected"));
    expectOnlySpecThreePicked();
    await confirmEnabled();
  });

  it("keeps a root selected when an unchecked delete only says it deleted nothing", async () => {
    act(() =>
      recordNegotiatedHostMethods(mockLocalHostEntry.hostId, LEGACY_COMPUTER),
    );
    tiles.open(["a-1", "a-3"]);
    rig.questions.answer("deleteArtifact", (request) => ({
      deleted: request.artifactId === "a-3",
    }));
    await openBulkDialog(["a-1", "a-3"]);

    fireEvent.click(await confirmEnabled());

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(toasts.messages).toHaveLength(1);
    expect(toasts.messages[0]).toMatch(/confirm/i);
    expect(isPicked("a-1")).toBe(true);
    expect(tiles.stateOf("a-1")).toEqual(TILES_UNTOUCHED);
  });

  function summarizedIds(): string[][] {
    return rig.questions
      .requests("summarizeSubtrees")
      .map((request) => [...request.selection.include].sort());
  }

  it("leaves a root answered not live out of the next read before the lane says so, and confirms the other afresh", async () => {
    // a-1 stays live in the lane, and the computer would still summarize it.
    rig.questions.answer("summarizeSubtrees", (request) => {
      computer.tickets = request.selection.include.length;
      return summaryOf(request);
    });
    let writes = 0;
    rig.questions.answer("deleteSubtree", (request) => {
      writes += 1;
      if (writes > 2) return DELETE_OK;
      computer.read = "r2";
      return request.artifactId === "a-1"
        ? { outcome: "notLive" }
        : { outcome: "changed" };
    });
    await openBulkDialog(["a-1", "a-3"]);

    fireEvent.click(await confirmEnabled());

    await waitFor(() => expect(shows(/^Delete "Spec three"\?$/)).toBe(true));
    await confirmEnabled();
    expect(shows(/1 ticket/)).toBe(true);
    expect(summarizedIds()).toEqual([["a-1", "a-3"], ["a-3"]]);
    expectOnlySpecThreePicked();
    fireEvent.click(confirmButton());

    await waitFor(() => expect(deleteRequests()).toHaveLength(3));
    const [, changed, again] = deleteRequests();
    expect(again.artifactId).toBe("a-3");
    expect(again.subtreeToken).toBe("token-r2-a-3");
    expect(again.actionId).not.toBe(changed.actionId);
    expect(
      toasts.messages.filter((message) => message.includes("confirm")),
    ).toEqual([]);
  });

  it("counts only the pending root in the unconfirmed notice, and reads that root alone", async () => {
    // Each wait for a receipt outlasts the time the computer keeps it.
    let skew = 0;
    const wall = Date.now.bind(Date);
    const monotonic = performance.now.bind(performance);
    vi.spyOn(Date, "now").mockImplementation(() => wall() + skew);
    vi.spyOn(performance, "now").mockImplementation(() => monotonic() + skew);
    vi.spyOn(DEFAULT_TRANSPORT_RETRY_POLICY, "sleep").mockImplementation(() => {
      skew += EPIC_INDEX_DELETE_RECEIPT_RETENTION_MS;
      return Promise.resolve();
    });
    rig.questions.answer("deleteSubtree", (request) =>
      request.artifactId === "a-1"
        ? { outcome: "notLive" }
        : { outcome: "pending" },
    );
    await openBulkDialog(["a-1", "a-3"]);

    fireEvent.click(await confirmEnabled());

    await waitFor(() => expect(summarizedIds()).toHaveLength(2));
    expect(summarizedIds()[1]).toEqual(["a-3"]);
    expect(toasts.messages).toEqual([
      "Couldn't confirm all 1 selected artifacts were deleted. Check them and delete any that weren't.",
    ]);
  });

  it("does not bring back a removed root the summary had already left out", async () => {
    rig.questions.answer("deleteSubtree", { outcome: "changed" });
    await openBulkDialog(["a-1", "a-3"]);
    await confirmEnabled();
    loseStanding(rig);
    act(() => rig.lane.remove([markerOf("a-1")]));
    regainStanding(rig);
    await confirmEnabled();
    expect(summarizedIds().at(-1)).toEqual(["a-3"]);

    act(() => rig.lane.upsert([rowEntry("a-1", 1)]));
    await screen.findByText("Spec one");
    expectOnlySpecThreePicked();
    const reads = summarizedIds().length;
    fireEvent.click(await confirmEnabled());

    await waitFor(() => expect(summarizedIds().length).toBeGreaterThan(reads));
    expect(summarizedIds().at(-1)).toEqual(["a-3"]);
    expect(deleteRequests().map((request) => request.artifactId)).toEqual([
      "a-3",
    ]);
  });

  it.each([
    {
      left: "the first summary found it gone",
      drop: async () => {
        const first = rig.questions.holdNext("summarizeSubtrees");
        await openBulkDialog(["a-1", "a-3"]);
        const request = await first.requested;
        // The computer has seen the deletion, and the lane has not said so.
        act(() => first.release(summaryWithout(request, ["a-1"])));
        await confirmEnabled();
        expect(shows(/^Delete "Spec three"\?$/)).toBe(true);
      },
    },
    {
      left: "the lane removed its row",
      drop: async () => {
        await openBulkDialog(["a-1", "a-3"]);
        await confirmEnabled();
        act(() => rig.lane.remove([markerOf("a-1")]));
      },
    },
  ])(
    "asks only for what is still selected after a hold when a pick left because $left, though the same artifact is back",
    async ({ drop }) => {
      await drop();
      await waitFor(() => expect(selectedCount()).toBe("1 selected"));

      loseStanding(rig);
      act(() => {
        rig.lane.remove([markerOf("a-1")]);
        rig.lane.upsert([rowEntry("a-1", 1)]);
      });
      computer.read = "r2";
      regainStanding(rig);

      await confirmEnabled();
      await waitFor(() => expect(shows(/^Delete "Spec three"\?$/)).toBe(true));
      await screen.findByText("Spec one");
      expectOnlySpecThreePicked();
      expect(summarizedIds().slice(1)).toEqual([["a-3"]]);
      fireEvent.click(confirmButton());

      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      expect(sentTokens()).toEqual(["token-r2-a-3"]);
    },
  );

  it.each([
    {
      ended: "before the hold",
      beforeHold: () => rig.lane.remove([markerOf("a-1")]),
      whileHeld: () => rig.lane.upsert([rowEntry("a-1", 1)]),
      exclude: [],
      selected: ["a-1", "a-2", "a-3"],
    },
    {
      ended: "during the hold",
      beforeHold: () => undefined,
      whileHeld: () => {
        rig.lane.remove([markerOf("a-1")]);
        rig.lane.upsert([rowEntry("a-1", 1)]);
      },
      exclude: ["a-1"],
      selected: ["a-2", "a-3"],
    },
  ])(
    "asks for a whole level as the sidebar has it when a row left out of it ended $ended and came back",
    async ({ beforeHold, whileHeld, exclude, selected }) => {
      rig.questions.answer("summarizeSubtrees", summaryOfLevels);
      await openRootLevelDialogWithout("a-1");
      await confirmEnabled();
      expect(shows(/^Delete 2 selected artifacts\?$/)).toBe(true);
      act(beforeHold);
      await waitFor(() => expect(selectedCount()).toBe("2 selected"));
      expect(rig.questions.requests("summarizeSubtrees")).toHaveLength(1);

      loseStanding(rig);
      act(whileHeld);
      const next = rig.questions.holdNext("summarizeSubtrees");
      regainStanding(rig);
      const request = await next.requested;
      const count = `${selected.length} selected`;
      await waitFor(() => expect(selectedCount()).toBe(count));
      expect(isPicked("a-1")).toBe(selected.includes("a-1"));
      expect(request.selection).toEqual({
        positions: [{ kind: "root" }],
        include: [],
        exclude,
      });
      expect(isDisabled(confirmButton())).toBe(true);
      fireEvent.click(confirmButton());

      computer.read = "r2";
      act(() => next.release(summaryOfLevels(request)));
      await confirmEnabled();
      within(dialog()).getByText(`Delete ${count} artifacts?`);
      expectNothingSent();
      fireEvent.click(confirmButton());

      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      expect(sentTokens()).toEqual(selected.map((id) => `token-r2-${id}`));
    },
  );

  it("drops a root it deleted from the sidebar selection and the next read before the lane says so", async () => {
    deleteOnlySpecOneAtFirst();
    await openBulkDialog(["a-1", "a-3"]);

    fireEvent.click(await confirmEnabled());

    await waitFor(() => expect(summarizedIds()).toHaveLength(2));
    expectOnlySpecThreePicked();
    fireEvent.click(await confirmEnabled());

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(summarizedIds()).toEqual([["a-1", "a-3"], ["a-3"]]);
    expect(sentIds()).toEqual(["a-1", "a-3", "a-3"]);
  });

  function selectionsRead() {
    return rig.questions
      .requests("summarizeSubtrees")
      .map((request) => request.selection);
  }

  it("leaves a root it deleted out of a level selected whole for the rest of the dialog, beside what the sidebar leaves out", async () => {
    // a-1 is back before the next read, and the lane has said neither.
    rig.questions.answer("summarizeSubtrees", summaryOfLevels);
    deleteOnlySpecOneAtFirst();
    await openRootLevelDialogWithout("a-2");
    fireEvent.click(await confirmEnabled());
    await waitFor(() => expect(selectionsRead()).toHaveLength(2));
    await confirmEnabled();

    loseStanding(rig);
    regainStanding(rig);
    await waitFor(() => expect(selectionsRead()).toHaveLength(3));
    await confirmEnabled();
    await waitFor(() => expect(shows(/^Delete "Spec three"\?$/)).toBe(true));
    fireEvent.click(confirmButton());

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    const level = { positions: [{ kind: "root" }], include: [] };
    expect(selectionsRead()).toEqual([
      { ...level, exclude: ["a-2"] },
      { ...level, exclude: ["a-1", "a-2"] },
      { ...level, exclude: ["a-1", "a-2"] },
    ]);
    expect(sentIds()).toEqual(["a-1", "a-3", "a-3"]);
  });

  it.each([
    {
      how: "with its level",
      select: async () => {
        fireEvent.click(await screen.findByText("Select all"));
        await toggleAndPressDelete([]);
      },
      next: { positions: [{ kind: "root" }], include: [], exclude: ["a-1"] },
      sent: ["a-1", "a-2", "a-3", "a-2", "a-3"],
    },
    {
      how: "by itself",
      select: () => toggleAndPressDelete(["a-1", "c-1", "a-3"]),
      next: { positions: [], include: ["a-3"], exclude: [] },
      sent: ["a-1", "a-3", "a-3"],
    },
  ])(
    "asks for no row under a root it deleted when the root is back before the next read, the row selected $how",
    async ({ select, next, sent }) => {
      act(() =>
        rig.lane.upsert([
          entryOf("c-1", { kind: "spec", title: "Child", parentId: "a-1" }),
        ]),
      );
      rig.questions.answer("summarizeSubtrees", summaryOfLevels);
      deleteOnlySpecOneAtFirst();
      await enterSelectionMode();
      await expandRow("a-1");
      await screen.findByTestId("epic-sidebar-select-c-1");
      await select();

      fireEvent.click(await confirmEnabled());
      await waitFor(() => expect(selectionsRead()).toHaveLength(2));
      fireEvent.click(await confirmEnabled());

      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      expect(selectionsRead().at(1)).toEqual(next);
      expect(sentIds()).toEqual(sent);
    },
  );

  it.each([
    {
      selected: "picks",
      open: () => openBulkDialog(["a-1", "a-3"]),
      left: "0 selected",
    },
    {
      selected: "a whole level",
      open: async () => {
        await enterSelectionMode();
        fireEvent.click(await screen.findByText("Select all"));
        await toggleAndPressDelete([]);
      },
      left: "3 selected",
    },
  ])(
    "closes at once when the first summary offers nothing to delete of $selected, keeping no pick it found gone",
    async ({ open, left }) => {
      const first = rig.questions.holdNext("summarizeSubtrees");
      await open();
      const request = await first.requested;

      act(() =>
        first.release(summaryWithout(request, request.selection.include)),
      );

      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      expect(selectedCount()).toBe(left);
      expectNothingSent();
    },
  );

  it.each([
    {
      route: "checked",
      methods: CHECKED_COMPUTER,
      sent: sentTokens,
      expected: ["token-r2-a-1", "token-r2-a-3"],
    },
    {
      route: "unchecked",
      methods: LEGACY_COMPUTER,
      sent: legacyIds,
      expected: ["a-1", "a-3"],
    },
  ])(
    "enables and sends on the fresh summary while no picked root's pin has an answer ($route delete)",
    async ({ methods, sent, expected }) => {
      act(() =>
        recordNegotiatedHostMethods(mockLocalHostEntry.hostId, methods),
      );
      await openBulkDialog(["a-1", "a-3"]);
      await confirmEnabled();
      loseStanding(rig);
      computer.read = "r2";

      regainStandingWithPinsWithheld();
      await confirmEnabled();
      expect(shows(/^Delete 2 selected artifacts\?$/)).toBe(true);
      expect(pinAnswered("a-1")).toBe(false);
      fireEvent.click(confirmButton());

      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      expect(sent()).toEqual(expected);
    },
  );

  it.each([
    {
      answer: "gone",
      change: () => undefined,
      reply: () => rig.lane.remove([markerOf("a-1")]),
    },
    {
      answer: "another creation",
      change: () => {
        rig.lane.remove([markerOf("a-1")]);
        rig.lane.upsert([rowEntry("a-1", 2)]);
      },
      reply: () => undefined,
    },
    {
      answer: "moved under a row the sidebar has open",
      change: () =>
        rig.lane.upsert([
          entryOf("a-1", {
            kind: "spec",
            title: "Spec one",
            createdAt: 1,
            parentId: "a-2",
          }),
        ]),
      reply: () => undefined,
    },
  ])(
    "offers a picked root while its pin is silent, and leaves it out for good once the pin answers $answer",
    async ({ change, reply }) => {
      act(() =>
        rig.lane.upsert([
          entryOf("c-2", { kind: "spec", title: "Child", parentId: "a-2" }),
        ]),
      );
      // The computer would still summarize every pick.
      rig.questions.answer("summarizeSubtrees", (request) => {
        const { include } = request.selection;
        return {
          ...summaryOf(request),
          notLive: [],
          subtrees: include.map((artifactId) => ({
            artifactId,
            subtreeToken: `token-${computer.read}-${artifactId}`,
            selected: 1,
          })),
          selectedByKind: { ...NO_DESCENDANTS, spec: include.length },
        };
      });
      await enterSelectionMode();
      await expandRow("a-2");
      await screen.findByTestId("epic-sidebar-select-c-2");
      await toggleAndPressDelete(["a-1", "a-3"]);
      await confirmEnabled();
      loseStanding(rig);
      act(change);
      computer.read = "r2";

      regainStandingWithPinsWithheld();
      await confirmEnabled();
      expect(shows(/^Delete 2 selected artifacts\?$/)).toBe(true);
      expect(pinAnswered("a-1")).toBe(false);

      act(() => {
        reply();
        rig.lane.session.resume();
      });
      await waitFor(() => expect(shows(/^Delete "Spec three"\?$/)).toBe(true));
      expect(selectedCount()).toBe("1 selected");
      fireEvent.click(await confirmEnabled());

      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      expect(sentTokens()).toEqual(["token-r2-a-3"]);
    },
  );

  it("stays up for its own delete's reply when the lane reports the rows gone first, after a hold", async () => {
    tiles.open(["a-1", "a-3"]);
    await openBulkDialog(["a-1", "a-3"]);
    await confirmEnabled();
    loseStanding(rig);
    computer.read = "r2";
    regainStanding(rig);
    await confirmEnabled();
    const replies = [
      rig.questions.holdNext("deleteSubtree"),
      rig.questions.holdNext("deleteSubtree"),
    ];
    fireEvent.click(confirmButton());
    await waitFor(() => expect(deleteRequests()).toHaveLength(2));

    act(() => rig.lane.remove([markerOf("a-1"), markerOf("a-3")]));
    await waitFor(() => expect(screen.queryByText("Spec one")).toBeNull());
    expect(screen.queryByRole("dialog")).not.toBeNull();
    act(() => {
      for (const reply of replies) reply.release(DELETE_OK);
    });

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(toasts.messages).toEqual([]);
    expect(tiles.stateOf("a-1")).toEqual(TILES_AFTER_CHECKED_DELETE);
    expect(tiles.stateOf("a-3")).toEqual(TILES_AFTER_CHECKED_DELETE);
    expect(sentTokens()).toEqual(["token-r2-a-1", "token-r2-a-3"]);
  });

  it("names a single pick once its title is answered in the present confirmation, with Delete enabled before and after", async () => {
    await openBulkDialog(["a-3"]);
    await confirmEnabled();
    expect(shows(/^Delete "Spec three"\?$/)).toBe(true);
    loseStanding(rig);
    act(() =>
      rig.lane.upsert([
        entryOf("a-3", { kind: "spec", title: "Renamed three" }),
      ]),
    );
    computer.read = "r2";

    regainStandingWithPinsWithheld();
    await confirmEnabled();
    expect(shows(/^Delete selected item\?$/)).toBe(true);
    expect(pinAnswered("a-3")).toBe(false);

    act(() => rig.lane.session.resume());
    await waitFor(() => expect(shows(/^Delete "Renamed three"\?$/)).toBe(true));
    expect(isDisabled(confirmButton())).toBe(false);
    fireEvent.click(confirmButton());

    await waitFor(() => expect(sentTokens()).toEqual(["token-r2-a-3"]));
  });

  it("keeps a picked child that the summary covers under its picked parent", async () => {
    act(() =>
      rig.lane.upsert([
        entryOf("c-1", { kind: "spec", title: "Child", parentId: "a-1" }),
      ]),
    );
    rig.questions.answer("summarizeSubtrees", () => ({
      kind: "answer",
      subtrees: [{ artifactId: "a-1", subtreeToken: "token-a-1", selected: 2 }],
      notLive: [],
      selectedByKind: { ...NO_DESCENDANTS, spec: 2 },
      descendantsByKind: NO_DESCENDANTS,
      nextCursor: null,
    }));
    renderSection();
    await screen.findByTestId("epic-sidebar-more-artifacts");
    act(() => {
      usePanelHeaderMenuStore
        .getState()
        .setMenuOpen(TAB_ID, "artifacts", "more", true);
    });
    fireEvent.click(await screen.findByText("Select artifacts"));
    await expandRow("a-1");
    fireEvent.click(await screen.findByTestId("epic-sidebar-select-c-1"));
    // The parent's box is pressed after the child's, so both are named.
    fireEvent.click(screen.getByTestId("epic-sidebar-select-a-1"));
    fireEvent.click(
      screen.getByTestId("epic-sidebar-delete-selected-artifacts"),
    );
    await confirmEnabled();
    expect(summarizedIds().at(-1)).toEqual(["a-1", "c-1"]);

    loseStanding(rig);
    regainStanding(rig);

    await confirmEnabled();
    expect(summarizedIds().length).toBeGreaterThan(1);
    expect(summarizedIds().at(-1)).toEqual(["a-1", "c-1"]);
  });

  it("asks the same request again while it is pending, and never the unchecked delete", async () => {
    vi.spyOn(DEFAULT_TRANSPORT_RETRY_POLICY, "sleep").mockResolvedValue();
    const asked = new Map<string, number>();
    rig.questions.answer("deleteSubtree", (request) => {
      const count = (asked.get(request.artifactId) ?? 0) + 1;
      asked.set(request.artifactId, count);
      return count < 3 ? { outcome: "pending" } : DELETE_OK;
    });
    await openBulkDialog(["a-1", "a-3"]);

    fireEvent.click(await confirmEnabled());

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    for (const id of ["a-1", "a-3"]) {
      const requests = deleteRequests().filter(
        (request) => request.artifactId === id,
      );
      expect(requests).toHaveLength(3);
      expect(new Set(requests.map((request) => request.actionId)).size).toBe(1);
      expect(
        new Set(requests.map((request) => request.subtreeToken)).size,
      ).toBe(1);
    }
    expect(legacyRequests()).toEqual([]);
  });

  it.each([
    {
      route: "checked",
      methods: CHECKED_COMPUTER,
      hold: () => {
        const held = rig.questions.holdNext("deleteSubtree");
        return () => held.release(DELETE_OK);
      },
      sent: () => deleteRequests().map((request) => request.artifactId),
    },
    {
      route: "unchecked",
      methods: LEGACY_COMPUTER,
      hold: () => {
        const held = rig.questions.holdNext("deleteArtifact");
        return () => held.release({ deleted: true });
      },
      sent: () => legacyRequests().map((request) => request.artifactId),
    },
  ])(
    "never sends the root still waiting for a slot once the role drops ($route delete)",
    async ({ methods, hold, sent }) => {
      const roots = ["a-1", "a-2", "a-3", "a-4"];
      act(() => {
        recordNegotiatedHostMethods(mockLocalHostEntry.hostId, methods);
        rig.lane.upsert([rowEntry("a-4", 1)]);
      });
      tiles.open(roots);
      const releases = [hold(), hold(), hold()];
      await openBulkDialog(roots);
      fireEvent.click(await confirmEnabled());
      await waitFor(() => expect(sent()).toHaveLength(3));

      setRole(null);
      act(() => {
        for (const release of releases) release();
      });
      await waitFor(() => expect(rig.queryClient.isMutating()).toBe(0));

      expect(sent()).toEqual(["a-1", "a-2", "a-3"]);
      for (const id of ["a-1", "a-2", "a-3"]) {
        expect(tiles.stateOf(id)).toEqual(TILES_AFTER_CHECKED_DELETE);
      }
      expect(tiles.stateOf("a-4")).toEqual(TILES_UNTOUCHED);
      expect(screen.queryByRole("dialog")).not.toBeNull();
      expect(isDisabled(confirmButton())).toBe(true);
    },
  );
});

describe("a Delete dialog opened before the row's pin has an answer", () => {
  it.each([
    {
      from: "a row",
      open: async () => {
        await pickRowMenuItem("Spec one", "epic-sidebar-delete-a-1");
        await screen.findByRole("dialog");
      },
      named: /^Delete spec "Renamed one"\?$/,
    },
    {
      from: "a selection of one",
      open: async () => {
        await startSelecting();
        await toggleAndPressDelete(["a-1"]);
      },
      named: /^Delete "Renamed one"\?$/,
    },
  ])(
    "names no title for $from read before a hold until the index answers one, with Delete enabled before and after",
    async ({ open, named }) => {
      renderSection();
      await screen.findByText("Spec one");
      const release = withholdFrames(["pins", "levelsChanged"]);
      loseStanding(rig);
      act(() =>
        rig.lane.upsert([
          entryOf("a-1", { kind: "spec", title: "Renamed one" }),
        ]),
      );
      regainStanding(rig);

      await open();
      await confirmEnabled();
      expect(shows(/^Delete selected item\?$/)).toBe(true);
      screen.getByText("Spec one");

      act(release);
      await waitFor(() => expect(shows(named)).toBe(true));
      expect(isDisabled(confirmButton())).toBe(false);
    },
  );

  it.each([
    { how: "read once", answer: () => undefined },
    {
      how: "said to be unchanged after a reconnect",
      answer: () => act(() => rig.lane.session.requestReconnect()),
    },
  ])(
    "names a row whose level was $how, with no answer from its pin",
    async ({ answer }) => {
      renderSection();
      await screen.findByText("Spec one");
      withholdFrames(["pins"]);
      answer();

      await pickRowMenuItem("Spec one", "epic-sidebar-delete-a-1");
      await screen.findByRole("dialog");
      await confirmEnabled();

      expect(shows(/^Delete spec "Spec one"\?$/)).toBe(true);
      expect(pinAnswered("a-1")).toBe(false);
    },
  );
});

describe("an unchecked delete still waiting for a slot when its pick's pin answers", () => {
  const PICKS = ["a-1", "a-2", "a-3", "a-4"];

  beforeEach(() => {
    act(() => {
      recordNegotiatedHostMethods(mockLocalHostEntry.hostId, LEGACY_COMPUTER);
      rig.lane.upsert([
        entryOf("p-1", { kind: "spec", title: "Parent" }),
        entryOf("c-1", { kind: "spec", title: "Child", parentId: "p-1" }),
        rowEntry("a-4", 1),
      ]);
    });
  });

  /** What left once a-4, waiting behind the other three, had its pin answered. */
  async function sentOnceAnswered(answerPins: () => void): Promise<string[]> {
    const holds = PICKS.slice(0, 3).map(() =>
      rig.questions.holdNext("deleteArtifact"),
    );
    fireEvent.click(await confirmEnabled());
    await waitFor(() => expect(legacyIds()).toHaveLength(3));
    expect(pinAnswered("a-4")).toBe(false);
    act(answerPins);
    expect(pinAnswered("a-4")).toBe(true);
    act(() => {
      for (const hold of holds) hold.release({ deleted: true });
    });
    await waitFor(() => expect(rig.queryClient.isMutating()).toBe(0));
    return legacyIds();
  }

  it("sends a pick made after the row moved, though its pin still had the old parent at the press", async () => {
    await enterSelectionMode();
    await expandRow("p-1");
    await screen.findByTestId("epic-sidebar-select-c-1");
    act(() => {
      indexSession().acquirePin("a-4", "row");
    });
    await waitFor(() => expect(pinAnswered("a-4")).toBe(true));
    loseStanding(rig);
    const answerPins = withholdFrames(["pins"]);
    act(() =>
      rig.lane.upsert([
        entryOf("a-4", {
          kind: "spec",
          title: "Spec four",
          createdAt: 1,
          parentId: "p-1",
        }),
      ]),
    );
    regainStanding(rig);
    await waitFor(() =>
      expect(
        screen
          .getByTestId("epic-sidebar-item-a-4")
          .closest("[aria-level]")
          ?.getAttribute("aria-level"),
      ).toBe("2"),
    );
    await toggleAndPressDelete(PICKS);
    await confirmEnabled();
    expect(pinHeard("a-4")).toMatchObject({ parentId: null });

    expect(await sentOnceAnswered(answerPins)).toEqual(PICKS);
  });

  it("does not send a pick replaced during a hold, though its pin was first taken after it and had no answer at the press", async () => {
    await openBulkDialog(PICKS);
    await confirmEnabled();
    loseStanding(rig);
    act(() => {
      rig.lane.remove([markerOf("a-4")]);
      rig.lane.upsert([rowEntry("a-4", 2)]);
    });
    const answerPins = withholdFrames(["pins"]);
    regainStanding(rig);
    act(() => {
      indexSession().acquirePin("a-4", "row");
    });

    expect(await sentOnceAnswered(answerPins)).toEqual(PICKS.slice(0, 3));
  });
});

describe("a Delete dialog whose summary cannot be loaded", () => {
  const REASON = "Couldn't load this selection.";
  const DIALOGS = [
    { kind: "row", findDelete: findRowDelete },
    { kind: "selection", findDelete: findSelectionDelete },
  ];

  /** The row menu's Delete, once the menu's own read of the row is over. */
  async function findRowDelete(): Promise<HTMLElement> {
    fireEvent.pointerDown(
      await screen.findByRole("button", {
        name: "Artifact actions for Spec one",
      }),
      { button: 0 },
    );
    const item = await screen.findByTestId("epic-sidebar-delete-a-1");
    await waitFor(() => expect(rig.queryClient.isFetching()).toBe(0));
    return item;
  }

  async function findSelectionDelete(): Promise<HTMLElement> {
    await startSelecting();
    for (const id of ["a-1", "a-3"])
      fireEvent.click(await screen.findByTestId(`epic-sidebar-select-${id}`));
    return screen.getByTestId("epic-sidebar-delete-selected-artifacts");
  }

  async function pressDelete(press: HTMLElement): Promise<void> {
    fireEvent.click(press);
    await screen.findByRole("dialog");
  }

  function reason(): string | null {
    const shown = within(dialog()).queryByTestId("confirm-blocked-reason");
    return shown === null ? null : shown.textContent;
  }

  beforeEach(async () => {
    const defaults = rig.queryClient.getDefaultOptions();
    rig.queryClient.setDefaultOptions({
      ...defaults,
      queries: { ...defaults.queries, retryDelay: 0 },
    });
    renderSection();
    await screen.findByTestId("epic-sidebar-more-artifacts");
  });

  it.each(DIALOGS)(
    "says so when the $kind's request fails, keeps Delete disabled, and closes on Cancel",
    async ({ findDelete }) => {
      const press = await findDelete();
      rig.questions.fail("summarizeSubtrees", "the computer failed");
      await pressDelete(press);

      await waitFor(() => expect(reason()).toBe(REASON));
      expect(isDisabled(confirmButton())).toBe(true);
      fireEvent.click(confirmButton());
      expectNothingSent();
      fireEvent.click(within(dialog()).getByText("Cancel"));
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    },
  );

  it.each(DIALOGS)(
    "drops the reason while the $kind's index is held, and reads again once it stands",
    async ({ findDelete }) => {
      const press = await findDelete();
      rig.questions.fail("summarizeSubtrees", "the computer failed");
      await pressDelete(press);
      await waitFor(() => expect(reason()).toBe(REASON));

      loseStanding(rig);
      expect(reason()).toBeNull();
      const next = rig.questions.holdNext("summarizeSubtrees");
      regainStanding(rig);
      const request = await next.requested;
      expect(reason()).toBeNull();
      expect(isDisabled(confirmButton())).toBe(true);
      act(() => next.release(summaryOf(request)));

      await confirmEnabled();
      expect(reason()).toBeNull();
    },
  );

  it("opens the row's dialog again without the reason its last read left", async () => {
    const press = await findRowDelete();
    rig.questions.fail("summarizeSubtrees", "the computer failed");
    await pressDelete(press);
    await waitFor(() => expect(reason()).toBe(REASON));
    fireEvent.click(within(dialog()).getByText("Cancel"));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    const again = await findRowDelete();
    const next = rig.questions.holdNext("summarizeSubtrees");

    await pressDelete(again);
    expect(reason()).toBeNull();
    const request = await next.requested;
    act(() => next.release(summaryOf(request)));

    await confirmEnabled();
  });

  it("says so when the roots it deleted make the next request too long, and asks for the level without them once reopened", async () => {
    // IDs have no length limit, so ten can outgrow the 256 KiB a request may take.
    const roots = Array.from(
      { length: 10 },
      (_, n) => `b-${n}-${"x".repeat(30_000)}`,
    );
    const pageOf = (ids: readonly string[], nextCursor: string | null) => ({
      kind: "answer" as const,
      subtrees: ids.map((id) => ({
        artifactId: id,
        subtreeToken: "token",
        selected: 1,
      })),
      notLive: [],
      selectedByKind: { ...NO_DESCENDANTS, spec: ids.length },
      descendantsByKind: NO_DESCENDANTS,
      nextCursor,
    });
    await startSelecting();
    fireEvent.click(await screen.findByText("Select all"));
    const press = screen.getByTestId("epic-sidebar-delete-selected-artifacts");
    rig.questions.answer("summarizeSubtrees", ({ cursor }) =>
      cursor === null
        ? pageOf(["a-3", ...roots.slice(0, 5)], "rest")
        : pageOf(roots.slice(5), null),
    );
    rig.questions.answer("deleteSubtree", ({ artifactId }) =>
      artifactId === "a-3" ? { outcome: "changed" } : DELETE_OK,
    );
    await pressDelete(press);
    const read = () => rig.questions.requests("summarizeSubtrees");
    const wholeLevel = {
      positions: [{ kind: "root" }],
      include: [],
      exclude: [],
    };

    fireEvent.click(await confirmEnabled());

    await waitFor(() => expect(reason()).toBe(REASON));
    expect(sentIds()).toHaveLength(11);
    expect(isDisabled(confirmButton())).toBe(true);
    expect(read().map(({ selection }) => selection)).toEqual([
      wholeLevel,
      wholeLevel,
    ]);
    fireEvent.click(within(dialog()).getByText("Cancel"));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

    await pressDelete(press);
    await confirmEnabled();
    expect(reason()).toBeNull();
    expect(read().at(2)?.selection).toEqual(wholeLevel);
  });

  it.each(DIALOGS)(
    "says so for the $kind only once an index that was loading is loading at the second ask too",
    async ({ findDelete }) => {
      const press = await findDelete();
      const asked = rig.questions.requests("summarizeSubtrees").length;
      const first = rig.questions.holdNext("summarizeSubtrees");
      const second = rig.questions.holdNext("summarizeSubtrees");
      const drawn: string[] = [];
      const watcher = new MutationObserver((changes) => {
        for (const change of changes)
          for (const node of change.addedNodes)
            drawn.push(node.textContent ?? "");
      });
      watcher.observe(document.body, { childList: true, subtree: true });
      await pressDelete(press);
      await first.requested;

      await act(async () => {
        first.release({ kind: "unavailable", reason: "loading" });
        await second.requested;
      });
      expect(drawn.filter((text) => text.includes(REASON))).toEqual([]);
      watcher.disconnect();
      act(() => second.release({ kind: "unavailable", reason: "loading" }));

      await waitFor(() => expect(reason()).toBe(REASON));
      expect(rig.questions.requests("summarizeSubtrees")).toHaveLength(
        asked + 2,
      );
    },
  );
});

describe("an open Delete dialog when its creation of the task is withdrawn for another", () => {
  const WINNER = ["a-1", "a-2", "a-3"].map((id) =>
    entryOf(id, {
      kind: "spec",
      title: `Winner ${id}`,
      createdAt: 1,
    }),
  );

  it.each([
    { kind: "row", open: openRowDialog },
    { kind: "selection", open: () => openBulkDialog(["a-1", "a-3"]) },
  ])(
    "drops the $kind dialog and keeps it closed over the winner's rows at the same IDs",
    async ({ open }) => {
      // An epoch names one creation of the task, and is opaque.
      act(() => rig.lane.changeAuthorityEpoch("creation-7f3a"));
      await open();
      await confirmEnabled();

      act(() => rig.lane.changeAuthorityEpoch("creation-c91e"));

      expect(screen.queryByRole("dialog")).toBeNull();
      act(() => {
        rig.lane.upsert(WINNER);
        rig.serveCurrentEpoch();
      });
      await screen.findByText("Winner a-1");
      expect(screen.queryByRole("dialog")).toBeNull();
      expectNothingSent();
    },
  );
});

describe("the sidebar selection's drop of picks a dialog reports ended", () => {
  let selection: LaneSelection | null = null;
  let tree: SidebarIndexTree | null = null;

  function SelectionProbe(): null {
    const lane = useArtifactIndexSelection();
    const index = useSidebarArtifactIndexTree();
    useLayoutEffect(() => {
      selection = lane;
      tree = index;
    }, [lane, index]);
    return null;
  }

  function Panel(): ReactNode {
    const session = useArtifactIndexDisplaySession();
    if (session === null) return null;
    return (
      <ArtifactIndexSelectionProvider session={session} tabId={TAB_ID}>
        <SelectionProbe />
        <ArtifactIndexTreePanelBody epicId={EPIC_ID} tabId={TAB_ID} />
      </ArtifactIndexSelectionProvider>
    );
  }

  // The dialog cannot be left while its delete is out, so the report an older
  // dialog would make is made here, to the mounted provider.
  it("ignores a report made for a selection the person has changed since", async () => {
    render(<Panel />, { wrapper: rig.Wrapper });
    await screen.findByText("Spec one");
    act(() => tree?.dispatch({ type: "enter" }));
    fireEvent.click(screen.getByTestId("epic-sidebar-select-a-1"));
    const opened = selection?.readSelectionRevision();
    if (opened === undefined) throw new Error("expected a selection");
    fireEvent.click(screen.getByTestId("epic-sidebar-select-a-1"));
    fireEvent.click(screen.getByTestId("epic-sidebar-select-a-1"));

    act(() => selection?.dropEndedPicks(new Set(["a-1"]), opened));

    expect(isPicked("a-1")).toBe(true);

    act(() =>
      selection?.dropEndedPicks(
        new Set(["a-1"]),
        selection.readSelectionRevision(),
      ),
    );

    expect(isPicked("a-1")).toBe(false);
  });
});
