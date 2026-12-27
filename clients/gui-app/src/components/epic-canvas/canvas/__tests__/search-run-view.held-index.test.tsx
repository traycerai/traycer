/**
 * `SearchRunView`'s artifact matches while the task's index is held: the
 * controller withdraws the active session and keeps the display one. What the
 * rows had drawn stays, and nothing opens.
 */
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  type RenderResult,
} from "@testing-library/react";
import { QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { WorkspaceSearchTextMatch } from "@traycer/protocol/host/workspace/unary-schemas";
import { Command, CommandList } from "@/components/ui/command";
import { SearchRunView } from "@/components/epic-canvas/canvas/search-run-view";
import { PaletteQueryProvider } from "@/lib/commands/palette-query-context";
import type { CommandContext } from "@/lib/commands/types";
import type { OpenTileIntoTargetGroupArgs } from "@/lib/commands/actions/open-into-target";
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
import { stubRouter } from "@/components/epic-canvas/canvas/__tests__/pane-opener-test-fixture";

const EPIC_ID = "epic-search-run-held";
const TAB_ID = "tab-search-run-held";
const OTHER_EPIC_ID = "epic-search-run-held-other";
const UNRESOLVED = "Couldn’t resolve this artifact path yet.";

const spies = vi.hoisted(() => ({
  openTileIntoTargetGroup: vi.fn<(args: OpenTileIntoTargetGroupArgs) => void>(),
  toast: vi.fn<(message: string) => void>(),
  results: [] as ReadonlyArray<WorkspaceSearchTextMatch>,
  searchedEpicId: "",
  hostClient: null as HostClient<import("@/lib/host").HostRpcRegistry> | null,
}));

vi.mock("@/lib/commands/actions", () => ({
  openTileIntoTargetGroup: spies.openTileIntoTargetGroup,
}));
vi.mock("sonner", () => ({ toast: (message: string) => spies.toast(message) }));
vi.mock("@/hooks/workspace/use-workspace-search-text-query", () => ({
  useWorkspaceSearchText: () => ({
    data: {
      epicId: spies.searchedEpicId,
      source: { kind: "epic-artifacts" },
      outcome: "ready",
      truncated: false,
      results: spies.results,
    },
    isError: false,
    error: null,
  }),
}));
vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostBinding: () => null,
  useAuthService: () => ({
    revalidateCurrentContext: () => Promise.resolve({ kind: "valid" as const }),
  }),
}));
vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: () => spies.hostClient,
}));
vi.mock("@/lib/host/use-durable-stream-transport", async () => {
  const { fakeDurableStreamTransports } =
    await import("@/lib/host/test-support/fake-durable-stream-transport");
  return {
    useDurableStreamTransportFactory: () =>
      fakeDurableStreamTransports().opener,
  };
});
vi.mock("@/hooks/host/use-effective-host-id", async () => {
  const { mockLocalHostEntry } =
    await import("@traycer-clients/shared/host-client/mock/mock-host-directory");
  return {
    useEffectiveHostId: () => mockLocalHostEntry.hostId,
    useDerivedEffectiveHostId: () => mockLocalHostEntry.hostId,
  };
});

const CTX: CommandContext = {
  pathname: "/",
  router: { ...stubRouter, navigateNestedFocus: vi.fn() },
  activeTabId: TAB_ID,
  activeEpicId: EPIC_ID,
  focusedComposerKind: null,
  targetGroupId: "group-1",
};

let rig: IndexLaneRig;

function match(relPath: string): WorkspaceSearchTextMatch {
  return {
    relPath,
    lineNumber: 1,
    column: 1,
    preview: { text: "needle in the ticket", ranges: [] },
  };
}

/** An answer naming every asked path `titleOf` it. */
function answerTitled(
  paths: readonly string[],
  titleOf: (path: string) => string,
) {
  return {
    kind: "answer" as const,
    paths: paths.map((path) => ({
      path,
      resolved: {
        result: "artifact" as const,
        artifactId: `id-${titleOf(path)}`,
        artifactKind: "ticket" as const,
        title: titleOf(path),
        naming: "confirmed" as const,
        object: { coverage: "confirmed" as const, object: null },
      },
    })),
  };
}

function view(epicId: string) {
  return (
    <QueryClientProvider client={rig.queryClient}>
      <TestEpicSessionTab epicId={epicId} tabId={`${TAB_ID}-${epicId}`}>
        <Command shouldFilter={false}>
          <PaletteQueryProvider value="needle">
            <CommandList>
              <SearchRunView
                target={{ kind: "artifact" }}
                ctx={{ ...CTX, activeEpicId: epicId }}
              />
            </CommandList>
          </PaletteQueryProvider>
        </Command>
      </TestEpicSessionTab>
    </QueryClientProvider>
  );
}

function asks() {
  return rig.questions.requests("resolvePaths");
}

async function expectHeld(epicId: string): Promise<void> {
  await waitFor(() => {
    expect(
      getEpicSessionController().readArtifactIndexSession(epicId),
    ).toBeNull();
  });
  expect(
    getEpicSessionController().readArtifactIndexDisplaySession(epicId),
  ).not.toBeNull();
}

async function hold(): Promise<void> {
  act(() => {
    rig.lane.setIndexConfirmed(false);
  });
  await expectHeld(EPIC_ID);
}

function standAgain(): void {
  act(() => {
    rig.lane.setIndexConfirmed(true);
  });
}

async function quiet(): Promise<void> {
  await act(async () => {
    await waitFor(() => {
      expect(rig.queryClient.isFetching()).toBe(0);
    });
  });
}

/** Clicks the only row, which must say it cannot be resolved and open nothing. */
function expectClickRefused(): void {
  spies.toast.mockClear();
  fireEvent.click(screen.getByRole("option"));
  expect(spies.toast.mock.calls).toEqual([[UNRESOLVED]]);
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

describe("SearchRunView's artifact matches while the index is held", () => {
  beforeEach(() => {
    spies.openTileIntoTargetGroup.mockClear();
    spies.toast.mockClear();
    spies.results = [match("tickets/held")];
    spies.searchedEpicId = EPIC_ID;
    rig = createAttestedIndexLaneRig({ epicId: EPIC_ID, tabId: TAB_ID });
    spies.hostClient = rig.questions.hostClient;
    rig.questions.answer("resolvePaths", (request) =>
      answerTitled(request.paths, () => "Held title"),
    );
  });

  afterEach(() => {
    cleanup();
    disposeIndexLaneRig();
    spies.hostClient = null;
  });

  it.each([
    {
      hold: "loses its standing",
      start: () => rig.lane.setIndexConfirmed(false),
    },
    { hold: "loses its subscription", start: () => rig.lane.session.drop() },
  ])(
    "keeps the matches' titles, and opens nothing, when the index $hold",
    async ({ start }) => {
      render(view(EPIC_ID));
      await screen.findByText("Held title");

      act(() => {
        start();
      });
      await waitFor(() => {
        expect(
          getEpicSessionController().readArtifactIndexSession(EPIC_ID),
        ).toBeNull();
      });
      expect(
        getEpicSessionController().readArtifactIndexDisplaySession(EPIC_ID),
      ).not.toBeNull();

      expect.soft(screen.queryByText("Held title")).not.toBeNull();
      fireEvent.click(screen.getByRole("option"));

      expect(spies.toast.mock.calls).toEqual([
        ["Couldn’t resolve this artifact path yet."],
      ]);
      expect(spies.openTileIntoTargetGroup).not.toHaveBeenCalled();
    },
  );

  async function drawTitle(): Promise<RenderResult> {
    const drawn = render(view(EPIC_ID));
    await screen.findByText("Held title");
    return drawn;
  }

  it("shows the path alone, and asks nothing, when the hold starts before the first answer", async () => {
    const first = rig.questions.holdNext("resolvePaths");
    render(view(EPIC_ID));
    await waitFor(() => {
      expect(asks()).toHaveLength(1);
    });

    await hold();
    await act(async () => {
      first.release(answerTitled(["tickets/held"], () => "Held title"));
      await quiet();
    });

    expect(screen.queryByText("Held title")).toBeNull();
    expect(screen.getByText("tickets/held")).not.toBeNull();
    expect(asks()).toHaveLength(1);
    expectClickRefused();
  });

  it("keeps the title, asks once more and opens nothing, until the new answer replaces it", async () => {
    await drawTitle();
    await hold();
    const next = rig.questions.holdNext("resolvePaths");

    standAgain();
    await waitFor(() => {
      expect(asks()).toHaveLength(2);
    });

    expect(screen.getByText("Held title")).not.toBeNull();
    expectClickRefused();
    await act(async () => {
      next.release(answerTitled(["tickets/held"], () => "New title"));
      await quiet();
    });
    await screen.findByText("New title");
    expect(screen.queryByText("Held title")).toBeNull();
    expect(asks()).toHaveLength(2);
  });

  it("names no row from the earlier page's answer when the matches change during a hold", async () => {
    const drawn = await drawTitle();
    await hold();

    spies.results = [match("tickets/held"), match("tickets/other")];
    drawn.rerender(view(EPIC_ID));

    expect(screen.getAllByRole("option")).toHaveLength(2);
    expect(screen.queryByText("Held title")).toBeNull();
    expect(screen.getByText("tickets/held")).not.toBeNull();
    expect(asks()).toHaveLength(1);
  });

  it("drops the title at another authority epoch, and never brings it back", async () => {
    await drawTitle();
    await hold();

    act(() => {
      rig.lane.changeAuthorityEpoch("epoch-2");
    });
    await waitFor(() => {
      expect(screen.queryByText("Held title")).toBeNull();
    });

    const first = rig.questions.holdNext("resolvePaths");
    const second = rig.questions.holdNext("resolvePaths");
    act(() => {
      rig.serveCurrentEpoch();
    });
    standAgain();
    await waitFor(() => {
      expect(asks().length).toBeGreaterThan(1);
    });
    expect(screen.queryByText("Held title")).toBeNull();

    await act(async () => {
      for (const ask of [first, second]) {
        ask.release(answerTitled(["tickets/held"], () => "Epoch title"));
      }
      await Promise.resolve();
    });
    await screen.findByText("Epoch title");
  });

  it("never shows one task's title for another", async () => {
    rig.questions.answer("resolvePaths", (request) =>
      answerTitled(request.paths, () =>
        request.epicId === EPIC_ID ? "Held title" : "Other title",
      ),
    );
    const drawn = await drawTitle();
    await hold();

    spies.searchedEpicId = OTHER_EPIC_ID;
    drawn.rerender(view(OTHER_EPIC_ID));
    expect(screen.queryByText("Held title")).toBeNull();
    standAgain();
    await screen.findByText("Other title");
    expect(screen.queryByText("Held title")).toBeNull();

    act(() => {
      rig.lane.setIndexConfirmed(false);
    });
    await expectHeld(OTHER_EPIC_ID);
    spies.searchedEpicId = EPIC_ID;
    drawn.rerender(view(EPIC_ID));

    expect(screen.queryByText("Other title")).toBeNull();
  });

  it.each([
    {
      failure: "a failed request",
      settle: () => rig.questions.fail("resolvePaths", "the computer failed"),
    },
    {
      failure: "an unavailable answer",
      settle: () =>
        rig.questions.answer("resolvePaths", {
          kind: "unavailable",
          reason: "notOpen",
        }),
    },
  ])(
    "drops the kept title once $failure settles the new ask",
    async ({ settle }) => {
      await drawTitle();
      await hold();
      settle();

      standAgain();

      await waitFor(
        () => {
          expect(screen.queryByText("Held title")).toBeNull();
        },
        { timeout: 10_000 },
      );
      expect(screen.getByText("tickets/held")).not.toBeNull();
      expectClickRefused();
    },
  );

  it("drops the kept title once access to the task is lost", async () => {
    await drawTitle();
    await hold();

    act(() => {
      loseAccess();
    });

    await waitFor(() => {
      expect(screen.queryByText("Held title")).toBeNull();
    });
  });
});

/** The task is served, under an index that has never been confirmed. */
async function servedUnconfirmed(): Promise<void> {
  await waitFor(() => {
    expect(
      __getOpenEpicRegistryForTests().peek(EPIC_ID)?.store.getState()
        .artifactRecordMode?.pair,
    ).toBe("state2Index1");
  });
  expect(
    getEpicSessionController().readArtifactIndexSession(EPIC_ID),
  ).toBeNull();
  expect(
    getEpicSessionController().readArtifactIndexDisplaySession(EPIC_ID),
  ).toBeNull();
}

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

describe("SearchRunView's artifact matches under an index never confirmed", () => {
  beforeEach(() => {
    spies.openTileIntoTargetGroup.mockClear();
    spies.toast.mockClear();
    spies.searchedEpicId = EPIC_ID;
  });

  afterEach(() => {
    cleanup();
    disposeIndexLaneRig();
    spies.hostClient = null;
  });

  it("says the path cannot be resolved yet until the first confirmation, then opens it", async () => {
    spies.results = [match("tickets/held")];
    rig = createAttestedIndexLaneRig({ epicId: EPIC_ID, tabId: TAB_ID });
    spies.hostClient = rig.questions.hostClient;
    rig.questions.answer("resolvePaths", (request) =>
      answerTitled(request.paths, () => "Held title"),
    );
    rig.lane.setIndexConfirmed(false);
    render(view(EPIC_ID));
    await servedUnconfirmed();
    await screen.findByRole("option");

    expectClickRefused();

    standAgain();
    await screen.findByText("Held title");
    spies.toast.mockClear();
    fireEvent.click(screen.getByRole("option"));
    expect(spies.toast).not.toHaveBeenCalled();
    expect(spies.openTileIntoTargetGroup).toHaveBeenCalledTimes(1);
  });

  it("shows and opens a whole-list task's own match at once, never confirmed, and through a records hold", () => {
    spies.results = [match("own-spec")];
    rig = createIndexLaneRig({ epicId: EPIC_ID, tabId: TAB_ID, lane: false });
    spies.hostClient = rig.questions.hostClient;
    rig.lane.setIndexConfirmed(false);
    render(view(EPIC_ID));
    act(() => {
      holdOwnArtifact(EPIC_ID);
    });

    expect(screen.getByText("Own title")).not.toBeNull();

    act(() => {
      __getOpenEpicRegistryForTests().peek(EPIC_ID)?.store.setState({
        artifactRecordMode: null,
        artifactRecordDisplayMode: WHOLE_LIST_MODE,
      });
    });
    expect(screen.getByText("Own title")).not.toBeNull();
    fireEvent.click(screen.getByRole("option"));

    expect(spies.toast).not.toHaveBeenCalled();
    expect(spies.openTileIntoTargetGroup).toHaveBeenCalledTimes(1);
    expect(rig.questions.allRequests()).toEqual([]);
  });
});
