/**
 * The Files opener's Artifacts file rows while the task's index is held: the
 * controller withdraws the active session and keeps the display one. The rows
 * keep their titles, and running one opens nothing.
 */
import {
  act,
  cleanup,
  renderHook,
  waitFor,
  type RenderHookResult,
} from "@testing-library/react";
import { QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { WorkspaceSearchPathResult } from "@traycer/protocol/host/workspace/unary-schemas";
import { getEpicSessionController } from "@/lib/registries/epic-session-controller";
import { TestEpicSessionTab } from "@/lib/registries/test-support/test-epic-session-tab";
import { useFilesOpenerItems } from "@/lib/commands/sources/open/files-subpage";
import { PaletteQueryProvider } from "@/lib/commands/palette-query-context";
import type { CommandContext, CommandItem } from "@/lib/commands/types";
import type { OpenTileIntoTargetGroupArgs } from "@/lib/commands/actions/open-into-target";
import {
  createAttestedIndexLaneRig,
  createIndexLaneRig,
  disposeIndexLaneRig,
  type IndexLaneRig,
} from "@/lib/host/test-support/index-lane-session-rig";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import { WHOLE_LIST_MODE } from "@/stores/epics/open-epic/test-support/whole-list-mode";
import { stubRouter } from "@/components/epic-canvas/canvas/__tests__/pane-opener-test-fixture";

const EPIC_ID = "epic-files-held";
const TAB_ID = "tab-files-held";
const OTHER_EPIC_ID = "epic-files-held-other";
const RESOLVING = "Resolving artifact paths…";
const UNAVAILABLE = "Some artifact paths are unavailable";

const spies = vi.hoisted(() => ({
  openTileIntoTargetGroup: vi.fn<(args: OpenTileIntoTargetGroupArgs) => void>(),
  // What the mocked `workspace.searchPaths` returns for the artifact source.
  results: [] as ReadonlyArray<WorkspaceSearchPathResult>,
  searchedEpicId: "",
  hostClient: null as HostClient<import("@/lib/host").HostRpcRegistry> | null,
}));

vi.mock("@/lib/commands/actions", () => ({
  openTileIntoTargetGroup: spies.openTileIntoTargetGroup,
}));
vi.mock("@/hooks/worktree/use-worktree-list-bindings-for-epic-query", () => ({
  useWorktreeListBindingsForEpicForClient: () => ({
    data: { rows: [] },
    isPending: false,
    isError: false,
  }),
}));
vi.mock("@/hooks/ui/use-debounced-value", () => ({
  useDebouncedValue: (value: unknown) => value,
}));
vi.mock("@/hooks/host/use-open-connect-computer", () => ({
  useOpenConnectComputer: () => () => undefined,
}));
vi.mock("@/hooks/workspace/use-workspace-search-paths-query", async () => {
  const actual = await vi.importActual(
    "@/hooks/workspace/use-workspace-search-paths-query",
  );
  return {
    ...actual,
    useWorkspaceSearchPathsForSource: () => ({
      data: {
        epicId: spies.searchedEpicId,
        source: { kind: "epic-artifacts" },
        outcome: "ready",
        truncated: false,
        results: spies.results,
      },
      isError: false,
      computerNeeded: false,
    }),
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
// The fake requester is addressed to the shared local entry; the session's
// serving host must be that same id, as the app checks.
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

let shownEpicId = "";

function Wrapper(props: { readonly children: ReactNode }): ReactNode {
  return (
    <QueryClientProvider client={rig.queryClient}>
      <TestEpicSessionTab
        epicId={shownEpicId}
        tabId={`${TAB_ID}-${shownEpicId}`}
      >
        <PaletteQueryProvider value="needle">
          {props.children}
        </PaletteQueryProvider>
      </TestEpicSessionTab>
    </QueryClientProvider>
  );
}

function file(relPath: string): WorkspaceSearchPathResult {
  return { kind: "file", relPath, name: relPath.split("/").at(-1) ?? relPath };
}

const TITLES: Readonly<Record<string, string>> = {
  "tickets/zeta": "Zeta",
  "tickets/alpha": "Alpha",
};
const ROWS = ["tickets / Zeta", "tickets / Alpha"];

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

function ownTitle(path: string): string {
  return TITLES[path];
}

function ctxFor(epicId: string): CommandContext {
  return { ...CTX, activeEpicId: epicId };
}

interface MountedStep {
  readonly step: RenderHookResult<ReadonlyArray<CommandItem>, unknown>;
  readonly labels: () => ReadonlyArray<CommandItem["label"]>;
}

function mountStep(): MountedStep {
  const root = renderHook(() => useFilesOpenerItems(CTX), {
    wrapper: Wrapper,
  });
  const subpage = root.result.current.find(
    (item) => item.id === "open:files:artifacts",
  )?.subpage;
  if (subpage === undefined || subpage === null) {
    throw new Error("the Files opener has no Artifacts step");
  }
  root.unmount();
  const step = renderHook(() => subpage.useItems(ctxFor(shownEpicId)), {
    wrapper: Wrapper,
  });
  return {
    step,
    labels: () => step.result.current.map((item) => item.label),
  };
}

async function drawRows() {
  const drawn = mountStep();
  await waitFor(() => {
    expect(drawn.labels()).toEqual(ROWS);
  });
  return drawn;
}

/** As the palette: a row that reads disabled is not run. */
function runEveryRow(drawn: MountedStep): void {
  act(() => {
    for (const item of drawn.step.result.current) {
      if (item.readDisabled?.() !== true && item.disabled !== true) {
        void item.run(CTX);
      }
    }
  });
  expect(spies.openTileIntoTargetGroup).not.toHaveBeenCalled();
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

describe("the Files opener's Artifacts file rows while the index is held", () => {
  beforeEach(() => {
    spies.openTileIntoTargetGroup.mockClear();
    spies.results = Object.keys(TITLES).map(file);
    spies.searchedEpicId = EPIC_ID;
    shownEpicId = EPIC_ID;
    rig = createAttestedIndexLaneRig({ epicId: EPIC_ID, tabId: TAB_ID });
    spies.hostClient = rig.questions.hostClient;
    rig.questions.answer("resolvePaths", (request) =>
      answerTitled(request.paths, ownTitle),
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
    "keeps the rows' titles, and opens none, when the index $hold",
    async ({ start }) => {
      const { step, labels } = await drawRows();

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

      expect.soft(labels()).toEqual(ROWS);
      act(() => {
        for (const item of step.result.current) {
          // As the palette does before it runs a row.
          if (item.readDisabled?.() !== true) void item.run(CTX);
        }
      });

      expect(spies.openTileIntoTargetGroup).not.toHaveBeenCalled();
    },
  );

  it("shows the resolving notice, and asks nothing, when the hold starts before the first answer", async () => {
    const first = rig.questions.holdNext("resolvePaths");
    const drawn = mountStep();
    await waitFor(() => {
      expect(asks()).toHaveLength(1);
    });

    await hold();
    await act(async () => {
      first.release(answerTitled(Object.keys(TITLES).sort(), ownTitle));
      await quiet();
    });

    expect(drawn.labels()).toEqual([RESOLVING]);
    expect(asks()).toHaveLength(1);
    runEveryRow(drawn);
  });

  it("keeps the rows, asks once more and opens none, until the new answer replaces them", async () => {
    const drawn = await drawRows();
    await hold();
    const next = rig.questions.holdNext("resolvePaths");

    standAgain();
    await waitFor(() => {
      expect(asks()).toHaveLength(2);
    });

    expect(drawn.labels()).toEqual(ROWS);
    runEveryRow(drawn);
    await act(async () => {
      next.release(
        answerTitled(
          Object.keys(TITLES).sort(),
          (path) => `New ${ownTitle(path)}`,
        ),
      );
      await quiet();
    });
    await waitFor(() => {
      expect(drawn.labels()).toEqual([
        "tickets / New Zeta",
        "tickets / New Alpha",
      ]);
    });
    expect(asks()).toHaveLength(2);
  });

  it("names no row from the earlier page's answer when the file results change during a hold", async () => {
    const drawn = await drawRows();
    await hold();

    spies.results = [...spies.results, file("tickets/beta")];
    drawn.step.rerender();

    expect(drawn.labels()).toEqual([RESOLVING]);
    expect(asks()).toHaveLength(1);
  });

  it("drops the rows at another authority epoch, and never brings them back", async () => {
    const drawn = await drawRows();
    await hold();

    act(() => {
      rig.lane.changeAuthorityEpoch("epoch-2");
    });
    await waitFor(() => {
      expect(drawn.labels()).not.toContain(ROWS[0]);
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
    expect(drawn.labels()).not.toContain(ROWS[0]);

    await act(async () => {
      for (const ask of [first, second]) {
        ask.release(
          answerTitled(
            Object.keys(TITLES).sort(),
            (path) => `Epoch ${ownTitle(path)}`,
          ),
        );
      }
      await Promise.resolve();
    });
    await waitFor(() => {
      expect(drawn.labels()).toEqual([
        "tickets / Epoch Zeta",
        "tickets / Epoch Alpha",
      ]);
    });
  });

  it("drops the rows once access to the task is lost", async () => {
    const drawn = await drawRows();
    await hold();

    act(() => {
      loseAccess();
    });

    await waitFor(() => {
      expect(drawn.labels()).not.toContain(ROWS[0]);
    });
  });

  it("never shows one task's rows for another", async () => {
    rig.questions.answer("resolvePaths", (request) =>
      answerTitled(request.paths, (path) =>
        request.epicId === EPIC_ID ? ownTitle(path) : `Other ${ownTitle(path)}`,
      ),
    );
    const otherRows = ["tickets / Other Zeta", "tickets / Other Alpha"];
    const drawn = await drawRows();
    await hold();

    shownEpicId = OTHER_EPIC_ID;
    spies.searchedEpicId = OTHER_EPIC_ID;
    drawn.step.rerender();
    expect(drawn.labels()).not.toContain(ROWS[0]);
    standAgain();
    await waitFor(() => {
      expect(drawn.labels()).toEqual(otherRows);
    });

    act(() => {
      rig.lane.setIndexConfirmed(false);
    });
    await expectHeld(OTHER_EPIC_ID);
    shownEpicId = EPIC_ID;
    spies.searchedEpicId = EPIC_ID;
    drawn.step.rerender();

    expect(drawn.labels()).not.toContain(otherRows[0]);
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
    "drops the kept rows once $failure settles the new ask",
    async ({ settle }) => {
      const drawn = await drawRows();
      await hold();
      settle();

      standAgain();

      await waitFor(
        () => {
          expect(drawn.labels()).toEqual([UNAVAILABLE]);
        },
        { timeout: 10_000 },
      );
      runEveryRow(drawn);
    },
  );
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

describe("the Files opener's Artifacts rows under an index never confirmed", () => {
  beforeEach(() => {
    spies.openTileIntoTargetGroup.mockClear();
    spies.searchedEpicId = EPIC_ID;
    shownEpicId = EPIC_ID;
  });

  afterEach(() => {
    cleanup();
    disposeIndexLaneRig();
    spies.hostClient = null;
  });

  it("says it is resolving until the first confirmation, then lists the rows and opens one", async () => {
    spies.results = Object.keys(TITLES).map(file);
    rig = createAttestedIndexLaneRig({ epicId: EPIC_ID, tabId: TAB_ID });
    spies.hostClient = rig.questions.hostClient;
    rig.questions.answer("resolvePaths", (request) =>
      answerTitled(request.paths, ownTitle),
    );
    rig.lane.setIndexConfirmed(false);
    const drawn = mountStep();
    await servedUnconfirmed();

    expect(drawn.labels()).toEqual([RESOLVING]);
    runEveryRow(drawn);
    // Nothing settles this wait but the confirmation: it never reads failed.
    await quiet();
    expect(drawn.labels()).toEqual([RESOLVING]);
    expect(drawn.labels()).not.toContain(UNAVAILABLE);

    standAgain();
    await waitFor(() => {
      expect(drawn.labels()).toEqual(ROWS);
    });
    act(() => {
      void drawn.step.result.current[0].run(CTX);
    });
    expect(spies.openTileIntoTargetGroup).toHaveBeenCalledTimes(1);
  });

  it("lists a whole-list task's own rows at once, never confirmed, and through a records hold", async () => {
    spies.results = [file("own-spec")];
    rig = createIndexLaneRig({ epicId: EPIC_ID, tabId: TAB_ID, lane: false });
    spies.hostClient = rig.questions.hostClient;
    rig.lane.setIndexConfirmed(false);
    const drawn = mountStep();
    await waitFor(() => {
      expect(__getOpenEpicRegistryForTests().peek(EPIC_ID)).not.toBeNull();
    });
    act(() => {
      holdOwnArtifact(EPIC_ID);
    });

    expect(drawn.labels()).toEqual(["Own title"]);

    act(() => {
      __getOpenEpicRegistryForTests().peek(EPIC_ID)?.store.setState({
        artifactRecordMode: null,
        artifactRecordDisplayMode: WHOLE_LIST_MODE,
      });
    });
    expect(drawn.labels()).toEqual(["Own title"]);
    act(() => {
      void drawn.step.result.current[0].run(CTX);
    });
    expect(spies.openTileIntoTargetGroup).toHaveBeenCalledTimes(1);
    expect(rig.questions.allRequests()).toEqual([]);
  });
});
