/**
 * The pane opener's Artifacts page while the task's index is held: the
 * controller withdraws the active session and keeps the display one. The rows
 * stay in the computer's order, and none of them opens.
 */
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  type RenderResult,
} from "@testing-library/react";
import { QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { entryOf } from "@traycer-clients/shared/epic-lanes/__testing__/epic-index-fixtures";
import type { CommandContext, CommandItem } from "@/lib/commands/types";
import { readSyncItems } from "@/lib/commands/__tests__/source-test-utils";
import {
  createAttestedIndexLaneRig,
  createIndexLaneRig,
  disposeIndexLaneRig,
  type IndexLaneRig,
} from "@/lib/host/test-support/index-lane-session-rig";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import { WHOLE_LIST_MODE } from "@/stores/epics/open-epic/test-support/whole-list-mode";
import { getEpicSessionController } from "@/lib/registries/epic-session-controller";
import { TestEpicSessionTab } from "@/lib/registries/test-support/test-epic-session-tab";
import { resetPaneOpenerFocusForTests } from "@/lib/canvas/focus-pane-opener";
import {
  resetOpenerFixture,
  searchInput,
  spies,
  type OpenTileArgs,
} from "./pane-opener-test-fixture";

const EPIC_ID = "epic-opener-held";
const TAB_ID = "tab-opener-held";
const GROUP_ID = "group-opener-held";
const DEBOUNCE_MS = 150;
const OTHER_EPIC_ID = "epic-opener-held-other";
/** Past every retry, and short of parking the hidden task. */
const FAR_PAST_ANY_RETRY_MS = 60_000;

const hostClientFor = vi.hoisted(() => ({
  current: null as
    | import("@traycer-clients/shared/host-client/host-client").HostClient<
        import("@/lib/host").HostRpcRegistry
      >
    | null,
}));

vi.mock("@/lib/commands/actions", async (importOriginal) => {
  const { spies } = await import("./pane-opener-test-fixture");
  return {
    ...(await importOriginal<typeof import("@/lib/commands/actions")>()),
    openTileIntoTargetGroup: (args: OpenTileArgs) =>
      spies.openTileIntoTargetGroup(args),
  };
});
vi.mock("@/hooks/epic/use-epic-session-host-id", () => ({
  useEpicSessionHostId: () => "host-1",
}));
vi.mock("@/hooks/epic/use-deleted-artifacts-available", () => ({
  useDeletedArtifactsAvailable: () => false,
}));
vi.mock("@/components/command-palette/command-palette-context", async () => {
  const { stubRouter } = await import("./pane-opener-test-fixture");
  return { useCommandPaletteRouter: () => stubRouter };
});
// The real Artifacts category alone: every other category reads host data this
// suite does not serve.
vi.mock("@/lib/commands/registry", async () => {
  const { openSource } = await vi.importActual<
    typeof import("@/lib/commands/sources/open.source")
  >("@/lib/commands/sources/open.source");
  return {
    getOpenerItems: (ctx: CommandContext): ReadonlyArray<CommandItem> =>
      readSyncItems(openSource.getItems(ctx)).filter(
        (item) => item.id === "open:category:artifacts",
      ),
  };
});
vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostBinding: () => null,
  useAuthService: () => ({
    revalidateCurrentContext: () => Promise.resolve({ kind: "valid" as const }),
  }),
}));
vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: () => hostClientFor.current,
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

import { PaneOpener } from "@/components/epic-canvas/canvas/pane-opener";

let rig: IndexLaneRig;

async function settle(ms: number): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

function optionNames(): string[] {
  return screen.queryAllByRole("option").map((option) => option.textContent);
}

function hit(id: string, title: string) {
  return { artifact: entryOf(id, { title }).artifact, ancestors: [] };
}

// Decomposed `e` + U+0301 titles under a composed query: the computer matches
// them, the palette's own scorer drops them.
const TITLES = ["Cafe\u0301 zeta", "Cafe\u0301 alpha"];
const COMPOSED_QUERY = "caf\u00e9";

function answerWith(titles: readonly string[]) {
  return {
    kind: "answer" as const,
    hits: titles.map((title) => hit(`spec-${title}`, title)),
    nextCursor: null,
  };
}

function view(epicId: string) {
  return (
    <QueryClientProvider client={rig.queryClient}>
      <TestEpicSessionTab epicId={epicId} tabId={`${TAB_ID}-${epicId}`}>
        <PaneOpener
          epicId={epicId}
          tabId={`${TAB_ID}-${epicId}`}
          groupId={GROUP_ID}
          active
        />
      </TestEpicSessionTab>
    </QueryClientProvider>
  );
}

async function openArtifactsPage(epicId: string) {
  const drawn = render(view(epicId));
  await settle(0);
  fireEvent.click(screen.getByRole("option", { name: /Artifacts/ }));
  await settle(0);
  return drawn;
}

async function typeQuery(query: string): Promise<void> {
  fireEvent.change(searchInput(), { target: { value: query } });
  await settle(DEBOUNCE_MS);
  await settle(0);
}

async function drawRows(): Promise<RenderResult> {
  const drawn = await openArtifactsPage(EPIC_ID);
  await typeQuery(COMPOSED_QUERY);
  expect(optionNames()).toEqual(TITLES);
  return drawn;
}

function asks() {
  return rig.questions.requests("searchTitles");
}

function expectHeld(epicId: string): void {
  expect(
    getEpicSessionController().readArtifactIndexSession(epicId),
  ).toBeNull();
  expect(
    getEpicSessionController().readArtifactIndexDisplaySession(epicId),
  ).not.toBeNull();
}

async function hold(): Promise<void> {
  act(() => {
    rig.lane.setIndexConfirmed(false);
  });
  await settle(DEBOUNCE_MS);
  expectHeld(EPIC_ID);
}

async function standAgain(): Promise<void> {
  act(() => {
    rig.lane.setIndexConfirmed(true);
  });
  await settle(0);
}

/** Through the opener, which is what refuses a row that cannot be read. */
async function clickEveryRow(): Promise<void> {
  for (const row of screen.queryAllByRole("option")) fireEvent.click(row);
  await settle(0);
  expect(spies.openTileIntoTargetGroup).not.toHaveBeenCalled();
}

/** The computer revokes this person's access to the task. */
function loseAccess(): void {
  rig.task().statusCallbacks().onTransition(
    {
      kind: "permissionChanged",
      hasBinaryPayload: false,
      authorityEpoch: rig.lane.authorityEpoch,
      securityEpoch: 2,
      permissionRole: null,
    },
    true,
  );
}

describe("the pane opener's Artifacts page while the index is held", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    rig = createAttestedIndexLaneRig({ epicId: EPIC_ID, tabId: TAB_ID });
    hostClientFor.current = rig.questions.hostClient;
  });

  afterEach(() => {
    cleanup();
    disposeIndexLaneRig();
    hostClientFor.current = null;
    resetPaneOpenerFocusForTests();
    resetOpenerFixture();
    vi.useRealTimers();
    vi.clearAllMocks();
  });

  it.each([
    {
      hold: "loses its standing",
      start: () => rig.lane.setIndexConfirmed(false),
    },
    { hold: "loses its subscription", start: () => rig.lane.session.drop() },
  ])(
    "keeps its rows in the computer's order, and opens none, when the index $hold",
    async ({ start }) => {
      rig.questions.answer("searchTitles", {
        kind: "answer",
        hits: TITLES.map((title, index) => hit(`spec-${String(index)}`, title)),
        nextCursor: null,
      });
      render(
        <PaneOpener
          epicId={EPIC_ID}
          tabId={TAB_ID}
          groupId={GROUP_ID}
          active
        />,
        { wrapper: rig.Wrapper },
      );
      await settle(0);
      fireEvent.click(screen.getByRole("option", { name: /Artifacts/ }));
      await settle(0);
      fireEvent.change(searchInput(), { target: { value: COMPOSED_QUERY } });
      await settle(DEBOUNCE_MS);
      await settle(0);
      expect(optionNames()).toEqual(TITLES);

      act(() => {
        start();
      });
      await settle(DEBOUNCE_MS);
      await settle(0);
      expect(
        getEpicSessionController().readArtifactIndexSession(EPIC_ID),
      ).toBeNull();
      expect(
        getEpicSessionController().readArtifactIndexDisplaySession(EPIC_ID),
      ).not.toBeNull();

      expect.soft(optionNames()).toEqual(TITLES);
      // Through the opener, which is what refuses a row that cannot be read.
      for (const row of screen.queryAllByRole("option")) fireEvent.click(row);
      await settle(0);

      expect(spies.openTileIntoTargetGroup).not.toHaveBeenCalled();
      expect(searchInput()).toHaveProperty("value", COMPOSED_QUERY);
      expect(optionNames()).toEqual(TITLES);
    },
  );

  it("shows the waiting row, and asks nothing, when the hold starts before the first answer", async () => {
    const first = rig.questions.holdNext("searchTitles");
    await openArtifactsPage(EPIC_ID);
    expect(asks()).toHaveLength(1);

    await hold();
    first.release(answerWith(TITLES));
    await settle(DEBOUNCE_MS);

    expect(optionNames()).toEqual(["Loading artifacts…"]);
    expect(asks()).toHaveLength(1);
    await clickEveryRow();
  });

  it("keeps the rows, asks once more and opens none, until the new answer replaces them", async () => {
    rig.questions.answer("searchTitles", answerWith(TITLES));
    await drawRows();
    await hold();
    const before = asks().length;
    const next = rig.questions.holdNext("searchTitles");

    await standAgain();

    expect(asks()).toHaveLength(before + 1);
    expect(optionNames()).toEqual(TITLES);
    await clickEveryRow();
    expect(optionNames()).toEqual(TITLES);

    next.release(answerWith(["Cafe\u0301 new"]));
    await settle(0);
    expect(optionNames()).toEqual(["Cafe\u0301 new"]);
    expect(asks()).toHaveLength(before + 1);
  });

  it("replaces the kept rows with a new answer that has none", async () => {
    rig.questions.answer("searchTitles", answerWith(TITLES));
    await drawRows();
    await hold();
    rig.questions.answer("searchTitles", answerWith([]));

    await standAgain();

    expect(optionNames()).toEqual([]);
  });

  it("never shows the earlier query's rows for another query typed during a hold", async () => {
    rig.questions.answer("searchTitles", answerWith(TITLES));
    await drawRows();
    await hold();
    const before = asks().length;

    await typeQuery("alpha");

    expect(optionNames()).toEqual(["Loading artifacts…"]);
    expect(asks()).toHaveLength(before);
  });

  it("drops the rows at another authority epoch, and never brings them back", async () => {
    rig.questions.answer("searchTitles", answerWith(TITLES));
    await drawRows();
    await hold();

    act(() => {
      rig.lane.changeAuthorityEpoch("epoch-2");
    });
    await settle(0);
    for (const title of TITLES) expect(optionNames()).not.toContain(title);

    const first = rig.questions.holdNext("searchTitles");
    const second = rig.questions.holdNext("searchTitles");
    act(() => {
      rig.serveCurrentEpoch();
    });
    await standAgain();
    for (const title of TITLES) expect(optionNames()).not.toContain(title);

    first.release(answerWith(["Cafe\u0301 epoch"]));
    second.release(answerWith(["Cafe\u0301 epoch"]));
    await settle(0);
    expect(optionNames()).toEqual(["Cafe\u0301 epoch"]);
  });

  it("never shows one task's rows for another", async () => {
    rig.questions.answer("searchTitles", (request) =>
      answerWith(
        request.epicId === EPIC_ID ? TITLES : ["Cafe\u0301 other task"],
      ),
    );
    const drawn = await drawRows();
    await hold();

    drawn.rerender(view(OTHER_EPIC_ID));
    await settle(DEBOUNCE_MS);
    for (const title of TITLES) expect(optionNames()).not.toContain(title);
    await standAgain();
    await settle(DEBOUNCE_MS);
    expect(optionNames()).toEqual(["Cafe\u0301 other task"]);

    act(() => {
      rig.lane.setIndexConfirmed(false);
    });
    await settle(0);
    expectHeld(OTHER_EPIC_ID);
    drawn.rerender(view(EPIC_ID));
    await settle(DEBOUNCE_MS);
    expect(optionNames()).not.toContain("Cafe\u0301 other task");
  });

  it.each([
    {
      failure: "a failed request",
      settleWith: () =>
        rig.questions.fail("searchTitles", "the computer failed"),
      look: "Artifacts could not be loaded",
    },
    {
      failure: "an unavailable answer",
      settleWith: () =>
        rig.questions.answer("searchTitles", {
          kind: "unavailable",
          reason: "notOpen",
        }),
      look: "Loading artifacts…",
    },
  ])(
    "drops the kept rows once $failure settles the new ask",
    async ({ settleWith, look }) => {
      rig.questions.answer("searchTitles", answerWith(TITLES));
      await drawRows();
      await hold();
      settleWith();

      await standAgain();
      await settle(FAR_PAST_ANY_RETRY_MS);

      expect(optionNames()).toEqual([look]);
      await clickEveryRow();
    },
  );

  it("drops the kept rows once access to the task is lost", async () => {
    rig.questions.answer("searchTitles", answerWith(TITLES));
    await drawRows();
    await hold();

    act(() => {
      loseAccess();
    });
    await settle(DEBOUNCE_MS);

    for (const title of TITLES) expect(optionNames()).not.toContain(title);
  });
});

/** Gives the task one artifact of its own, as its whole list would. */
function holdOwnArtifact(epicId: string): void {
  const handle = __getOpenEpicRegistryForTests().peek(epicId);
  if (handle === null) throw new Error("the task has not opened");
  const row = {
    id: "own",
    title: "Own title",
    parentId: null,
    status: null,
    createdAt: 0,
    updatedAt: 0,
  };
  handle.store.setState({
    snapshotLoaded: true,
    artifactRecordMode: WHOLE_LIST_MODE,
    artifacts: {
      allIds: ["own"],
      byId: {
        own: {
          ...row,
          kind: "spec",
          folderName: "own-spec",
          artifactRoomId: null,
          createdManually: false,
        },
      },
    },
    tree: {
      rootIds: ["own"],
      childrenByParent: {},
      nodeById: { own: { ...row, type: "spec" } },
    },
  });
}

describe("the pane opener's Artifacts page under an index never confirmed", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    cleanup();
    disposeIndexLaneRig();
    hostClientFor.current = null;
    resetPaneOpenerFocusForTests();
    resetOpenerFixture();
    vi.useRealTimers();
    vi.clearAllMocks();
  });

  it("loads until the first confirmation, then lists the rows and opens one", async () => {
    rig = createAttestedIndexLaneRig({ epicId: EPIC_ID, tabId: TAB_ID });
    hostClientFor.current = rig.questions.hostClient;
    rig.questions.answer("searchTitles", answerWith(["Alpha"]));
    rig.lane.setIndexConfirmed(false);
    await openArtifactsPage(EPIC_ID);
    await settle(DEBOUNCE_MS);
    expect(
      __getOpenEpicRegistryForTests().peek(EPIC_ID)?.store.getState()
        .artifactRecordMode?.pair,
    ).toBe("state2Index1");
    expect(
      getEpicSessionController().readArtifactIndexSession(EPIC_ID),
    ).toBeNull();
    expect(
      getEpicSessionController().readArtifactIndexDisplaySession(EPIC_ID),
    ).toBeNull();

    expect(optionNames()).toEqual(["Loading artifacts…"]);
    await clickEveryRow();
    // Typed text does not filter the waiting row out.
    await typeQuery("alpha");
    expect(optionNames()).toEqual(["Loading artifacts…"]);
    expect(screen.queryByText(/No matches/)).toBeNull();

    await standAgain();
    await settle(DEBOUNCE_MS);
    expect(optionNames()).toEqual(["Alpha"]);
    fireEvent.click(screen.getByRole("option", { name: "Alpha" }));
    await settle(0);
    expect(spies.openTileIntoTargetGroup).toHaveBeenCalledTimes(1);
  });

  it("lists a whole-list task's own rows at once, never confirmed, and through a records hold", async () => {
    rig = createIndexLaneRig({ epicId: EPIC_ID, tabId: TAB_ID, lane: false });
    hostClientFor.current = rig.questions.hostClient;
    rig.lane.setIndexConfirmed(false);
    await openArtifactsPage(EPIC_ID);
    act(() => {
      holdOwnArtifact(EPIC_ID);
    });
    await settle(DEBOUNCE_MS);

    expect(optionNames()).toEqual(["Own title"]);

    act(() => {
      __getOpenEpicRegistryForTests().peek(EPIC_ID)?.store.setState({
        artifactRecordMode: null,
        artifactRecordDisplayMode: WHOLE_LIST_MODE,
      });
    });
    await settle(DEBOUNCE_MS);
    expect(optionNames()).toEqual(["Own title"]);
    fireEvent.click(screen.getByRole("option", { name: "Own title" }));
    await settle(0);
    expect(spies.openTileIntoTargetGroup).toHaveBeenCalledTimes(1);
    expect(rig.questions.allRequests()).toEqual([]);
  });
});
