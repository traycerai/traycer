import {
  confirmEnabled,
  shows,
  rig,
  confirmButton,
  expectNothingSent,
  computer,
  summaryOf,
  sentTokens,
  CHECKED_COMPUTER,
  LEGACY_COMPUTER,
  legacyIds,
  regainStandingWithPinsWithheld,
  pinAnswered,
  summaryWithout,
  dialog,
  tiles,
  DELETE_OK,
  toasts,
  deleteRequests,
  setRole,
  startSelecting,
  toggleAndPressDelete,
  renderSection,
  enterSelectionMode,
  expandRow,
  indexSession,
  openBulkDialog,
  sentIds,
  TAB_ID,
  EPIC_ID,
  isPicked,
} from "./fresh-delete-confirmation.index-lane-test-support";
import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
  render,
} from "@testing-library/react";
import { useLayoutEffect, type ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  entryOf,
  markerOf,
} from "@traycer-clients/shared/epic-lanes/__testing__/epic-index-fixtures";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { recordNegotiatedHostMethods } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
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
  rowEntry,
} from "@/components/epic-canvas/sidebar/test-support/index-lane-artifacts-section";
import { TILES_UNTOUCHED } from "@/components/epic-canvas/sidebar/test-support/open-artifact-tiles-in-two-tabs";
import { useArtifactIndexDisplaySession } from "@/stores/epics/artifact-index/artifact-index-session-context";
import { HOST_UNKNOWN_OUTCOME_NOTICE } from "@/lib/host/host-write-outcome";
import { indexPinOf } from "@/stores/epics/artifact-index/artifact-index-store";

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

async function openRowDialog(): Promise<void> {
  renderSection();
  await pickRowMenuItem("Spec one", "epic-sidebar-delete-a-1");
  await screen.findByRole("dialog");
}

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

  it.each([
    ["checked", "unchanged", false],
    ["legacy", "unchanged", false],
    ["checked", "refreshed", false],
    ["legacy", "refreshed", false],
    ["checked", "replacement", true],
    ["legacy", "replacement", true],
    ["checked", "pending", true],
    ["checked", "unconfirmed", true],
  ] as const)(
    "handles a %s delete reply after the row leaves the tree (%s)",
    async (route, scenario, warns) => {
      const legacy = route === "legacy";
      if (legacy)
        act(() =>
          recordNegotiatedHostMethods(
            mockLocalHostEntry.hostId,
            LEGACY_COMPUTER,
          ),
        );
      const held = rig.questions.holdNext(
        legacy ? "deleteArtifact" : "deleteSubtree",
      );
      await openRowDialog();
      fireEvent.click(await confirmEnabled());
      await held.requested;

      act(() => rig.lane.remove([markerOf("a-1")]));
      await waitFor(() => {
        expect(screen.queryByRole("dialog")).toBeNull();
        expect(screen.queryByText("Spec one")).toBeNull();
      });
      expect(rig.queryClient.isMutating()).toBe(1);
      expect(toasts.messages).toEqual([]);

      if (scenario === "replacement")
        act(() => rig.lane.changeAuthorityEpoch("replacement-task"));
      if (scenario === "unconfirmed") loseStanding(rig);
      if (scenario === "refreshed") {
        loseStanding(rig);
        regainStanding(rig);
      }
      act(() => {
        if (legacy) held.release({ deleted: true });
        else if (scenario === "pending") held.release({ outcome: "pending" });
        else held.release(DELETE_OK);
      });
      await waitFor(() => expect(rig.queryClient.isMutating()).toBe(0));
      expect(toasts.messages).toEqual(
        warns ? [HOST_UNKNOWN_OUTCOME_NOTICE] : [],
      );
      expect(deleteRequests()).toHaveLength(legacy ? 0 : 1);
      expect(legacyIds()).toHaveLength(legacy ? 1 : 0);
    },
  );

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
