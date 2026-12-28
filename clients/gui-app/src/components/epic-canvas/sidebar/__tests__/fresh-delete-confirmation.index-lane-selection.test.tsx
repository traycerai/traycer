import {
  openBulkDialog,
  confirmEnabled,
  shows,
  rig,
  confirmButton,
  expectNothingSent,
  computer,
  summaryOf,
  sentTokens,
  deleteRequests,
  legacyRequests,
  DELETE_OK,
  tiles,
  toasts,
  LEGACY_COMPUTER,
  isPicked,
  summaryWithout,
  dialog,
  sentIds,
  toggleAndPressDelete,
  enterSelectionMode,
  expandRow,
  CHECKED_COMPUTER,
  legacyIds,
  regainStandingWithPinsWithheld,
  pinAnswered,
  renderSection,
  TAB_ID,
  setRole,
} from "./fresh-delete-confirmation.index-lane-test-support";
import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import {
  entryOf,
  markerOf,
} from "@traycer-clients/shared/epic-lanes/__testing__/epic-index-fixtures";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { recordNegotiatedHostMethods } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { DEFAULT_TRANSPORT_RETRY_POLICY } from "@traycer-clients/shared/host-transport/retrying-messenger";
import {
  isDisabled,
  loseStanding,
  NO_DESCENDANTS,
  regainStanding,
  rowEntry,
} from "@/components/epic-canvas/sidebar/test-support/index-lane-artifacts-section";
import {
  TILES_AFTER_CHECKED_DELETE,
  TILES_UNTOUCHED,
} from "@/components/epic-canvas/sidebar/test-support/open-artifact-tiles-in-two-tabs";
import { usePanelHeaderMenuStore } from "@/stores/epics/panel-header-menu-store";
import { EPIC_INDEX_DELETE_RECEIPT_RETENTION_MS } from "@traycer/protocol/host/epic/index-delete";
import type { EpicIndexSummarizeSubtreesRequest } from "@traycer/protocol/host/epic/index-questions";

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

/** a-1 is deleted. Any other root has changed the first time it is asked for. */
function deleteOnlySpecOneAtFirst(): void {
  const asked = new Set<string>();
  rig.questions.answer("deleteSubtree", ({ artifactId }) => {
    const again = asked.has(artifactId);
    asked.add(artifactId);
    return artifactId === "a-1" || again ? DELETE_OK : { outcome: "changed" };
  });
}

function selectedCount(): string | null {
  return screen.getByTestId("epic-sidebar-artifact-selection-count")
    .textContent;
}

/** The sidebar's selection keeps a-3 alone, still in selection mode. */
function expectOnlySpecThreePicked(): void {
  expect(selectedCount()).toBe("1 selected");
  expect(isPicked("a-1")).toBe(false);
  expect(isPicked("a-3")).toBe(true);
}

/** The dialog for the root level selected whole, with `id` left out of it. */
async function openRootLevelDialogWithout(id: string): Promise<void> {
  await enterSelectionMode();
  fireEvent.click(await screen.findByText("Select all"));
  await toggleAndPressDelete([id]);
}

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

  it.each(["success", "partial", "replacement"] as const)(
    "reports only unanswered selections after both rows leave before their replies (%s)",
    async (scenario) => {
      act(() =>
        recordNegotiatedHostMethods(mockLocalHostEntry.hostId, LEGACY_COMPUTER),
      );
      const first = rig.questions.holdNext("deleteArtifact");
      const second = rig.questions.holdNext("deleteArtifact");
      await openBulkDialog(["a-1", "a-3"]);
      fireEvent.click(await confirmEnabled());
      await waitFor(() => expect(legacyIds()).toEqual(["a-1", "a-3"]));
      act(() => rig.lane.remove([markerOf("a-1"), markerOf("a-3")]));
      loseStanding(rig);
      regainStanding(rig);
      if (scenario === "replacement")
        act(() => rig.lane.changeAuthorityEpoch("another-task"));
      await waitFor(() => expect(screen.queryByText("Spec one")).toBeNull());
      expect(toasts.messages).toEqual([]);
      act(() => {
        first.release({ deleted: true });
        second.release({ deleted: scenario !== "partial" });
      });
      await waitFor(() => expect(rig.queryClient.isMutating()).toBe(0));
      expect(legacyIds()).toEqual(["a-1", "a-3"]);
      expect(toasts.messages).toEqual(
        scenario === "success"
          ? []
          : [
              expect.stringContaining(
                scenario === "partial" ? "1 selected" : "2 selected",
              ),
            ],
      );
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
