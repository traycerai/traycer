/**
 * The Files opener's Artifacts step for a task read through the index lane,
 * driven through the real `useFilesOpenerItems` and the step's own
 * `useItems` under a real task session served by the fake lane. The host's
 * `workspace.searchPaths` ranks and bounds the page (mocked here); what a
 * path names, and whether its row opens, is `epic.index.resolvePaths` alone.
 */
import {
  act,
  cleanup,
  renderHook,
  waitFor,
  type RenderHookResult,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { EpicIndexResolvedPath } from "@traycer/protocol/host/epic/index-questions";
import type { WorkspaceSearchPathResult } from "@traycer/protocol/host/workspace/unary-schemas";
import { epicIndexConfirmationOf } from "@/hooks/epic/use-epic-index-question";
import { getEpicSessionController } from "@/lib/registries/epic-session-controller";
import { useFilesOpenerItems } from "@/lib/commands/sources/open/files-subpage";
import { PaletteQueryProvider } from "@/lib/commands/palette-query-context";
import type { CommandContext, CommandItem } from "@/lib/commands/types";
import type { OpenTileIntoTargetGroupArgs } from "@/lib/commands/actions/open-into-target";
import {
  createIndexLaneRig,
  disposeIndexLaneRig,
  type IndexLaneRig,
} from "@/lib/host/test-support/index-lane-session-rig";
import { serveWholeList } from "@/lib/host/test-support/serve-whole-list";
import {
  __getOpenEpicRegistryForTests,
  getEpicSessionHandleHostId,
} from "@/lib/registries/epic-session-registry";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { stubRouter } from "@/components/epic-canvas/canvas/__tests__/pane-opener-test-fixture";

const EPIC_ID = "epic-files-artifacts";
const TAB_ID = "tab-files-artifacts";
const RESOLVING_ID = "open:files:artifacts:resolving";

const spies = vi.hoisted(() => ({
  openTileIntoTargetGroup: vi.fn<(args: OpenTileIntoTargetGroupArgs) => void>(),
  // What the mocked `workspace.searchPaths` returns for the artifact source.
  results: [] as ReadonlyArray<WorkspaceSearchPathResult>,
  // A failed refetch keeps the last ready payload beside its error.
  searchFails: false,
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
        epicId: EPIC_ID,
        source: { kind: "epic-artifacts" },
        outcome: "ready",
        truncated: false,
        results: spies.results,
      },
      isError: spies.searchFails,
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
let paletteQuery = "";

function Wrapper(props: { readonly children: ReactNode }): ReactNode {
  return (
    <rig.Wrapper>
      <PaletteQueryProvider value={paletteQuery}>
        {props.children}
      </PaletteQueryProvider>
    </rig.Wrapper>
  );
}

function file(relPath: string): WorkspaceSearchPathResult {
  return { kind: "file", relPath, name: relPath.split("/").at(-1) ?? relPath };
}

function artifactPath(
  id: string,
  kind: "spec" | "ticket",
  title: string,
  naming: "confirmed" | "local",
): EpicIndexResolvedPath {
  return {
    result: "artifact",
    artifactId: id,
    artifactKind: kind,
    title,
    naming,
    object: { coverage: "confirmed", object: null },
  };
}

/** Answers every `resolvePaths` request from `byPath`; an unlisted path is `notFound`. */
function serve(byPath: ReadonlyMap<string, EpicIndexResolvedPath>): void {
  rig.questions.answer("resolvePaths", (request) => ({
    kind: "answer",
    paths: request.paths.map((path) => ({
      path,
      resolved: byPath.get(path) ?? { result: "notFound" },
    })),
  }));
}

type StepView = RenderHookResult<ReadonlyArray<CommandItem>, unknown>;

/** The Artifacts step's items, reached the way the opener reaches them. */
function mountArtifactsStep(): StepView {
  const root = renderHook(() => useFilesOpenerItems(CTX), {
    wrapper: Wrapper,
  });
  const artifacts = root.result.current.find(
    (item) => item.id === "open:files:artifacts",
  );
  const subpage = artifacts?.subpage ?? null;
  if (subpage === null)
    throw new Error("the Files opener has no Artifacts step");
  root.unmount();
  return renderHook(() => subpage.useItems(CTX), { wrapper: Wrapper });
}

function search(view: StepView, query: string): void {
  paletteQuery = query;
  view.rerender();
}

function labels(view: StepView): string[] {
  return view.result.current.map((item) => item.label);
}

function leafOf(view: StepView, label: string): CommandItem {
  const leaf = view.result.current.find((item) => item.label === label);
  if (leaf === undefined) throw new Error(`no row labelled ${label}`);
  return leaf;
}

function servingHostId(): string | null {
  const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
  return handle === null ? null : getEpicSessionHandleHostId(handle);
}

function run(item: CommandItem): void {
  act(() => {
    void item.run(CTX);
  });
}

async function requestsSeen(count: number): Promise<void> {
  await waitFor(() => {
    expect(rig.questions.requests("resolvePaths")).toHaveLength(count);
  });
}

describe("the Files opener's Artifacts step on a task read through the index lane", () => {
  beforeEach(() => {
    paletteQuery = "";
    spies.openTileIntoTargetGroup.mockClear();
    spies.results = [];
    spies.searchFails = false;
    rig = createIndexLaneRig({ epicId: EPIC_ID, tabId: TAB_ID, lane: true });
    spies.hostClient = rig.questions.hostClient;
  });

  afterEach(() => {
    cleanup();
    disposeIndexLaneRig();
    spies.hostClient = null;
  });

  it("keeps the host's ranking and asks once for the sorted distinct file paths", async () => {
    spies.results = [
      file("tickets/zeta"),
      file("tickets/alpha"),
      { kind: "folder", relPath: "tickets", name: "tickets" },
      file("specs/overview"),
    ];
    serve(
      new Map([
        ["tickets/zeta", artifactPath("t-zeta", "ticket", "Zeta", "confirmed")],
        [
          "tickets/alpha",
          artifactPath("t-alpha", "ticket", "Alpha", "confirmed"),
        ],
        [
          "specs/overview",
          artifactPath("s-overview", "spec", "Overview", "confirmed"),
        ],
      ]),
    );

    const view = mountArtifactsStep();
    search(view, "needle");
    await waitFor(() => {
      expect(labels(view)).toEqual([
        "tickets / Zeta",
        "tickets / Alpha",
        "specs / Overview",
      ]);
    });

    expect(rig.questions.requests("resolvePaths")).toEqual([
      {
        epicId: EPIC_ID,
        paths: ["specs/overview", "tickets/alpha", "tickets/zeta"],
      },
    ]);
  });

  it("asks for a whole bounded result page in one sorted request", async () => {
    const page = Array.from(
      { length: 50 },
      (_, index) => `tickets/t-${String((index * 17) % 50).padStart(3, "0")}`,
    );
    spies.results = page.map(file);
    serve(new Map());

    const view = mountArtifactsStep();
    search(view, "needle");
    await requestsSeen(1);

    expect(rig.questions.requests("resolvePaths")).toEqual([
      { epicId: EPIC_ID, paths: [...page].sort() },
    ]);
    expect(new Set(page).size).toBe(50);
  });

  it.each(["confirmed", "local"] as const)(
    "opens the stable ID of a %s path on the serving computer",
    async (naming) => {
      spies.results = [file("tickets/one")];
      serve(
        new Map([
          ["tickets/one", artifactPath("ticket-one", "ticket", "One", naming)],
        ]),
      );

      const view = mountArtifactsStep();
      search(view, "needle");
      await waitFor(() => {
        expect(labels(view)).toEqual(["tickets / One"]);
      });
      run(leafOf(view, "tickets / One"));

      expect(servingHostId()).toBe(mockLocalHostEntry.hostId);
      expect(spies.openTileIntoTargetGroup).toHaveBeenCalledTimes(1);
      expect(spies.openTileIntoTargetGroup.mock.calls[0][0]).toMatchObject({
        tabId: TAB_ID,
        groupId: "group-1",
        ref: {
          id: "ticket-one",
          type: "ticket",
          name: "One",
          hostId: servingHostId(),
        },
      });
    },
  );

  it("offers no row to open for an ambiguous, unconfirmed or missing path, and says the unconfirmed one is unavailable", async () => {
    spies.results = [
      file("tickets/ok"),
      file("tickets/ambiguous"),
      file("tickets/unconfirmed"),
      file("tickets/missing"),
    ];
    serve(
      new Map<string, EpicIndexResolvedPath>([
        ["tickets/ok", artifactPath("t-ok", "ticket", "Ok", "confirmed")],
        ["tickets/ambiguous", { result: "ambiguous" }],
        ["tickets/unconfirmed", { result: "unconfirmed" }],
      ]),
    );

    const view = mountArtifactsStep();
    search(view, "needle");
    await waitFor(() => {
      expect(view.result.current.map((item) => item.id)).toContain(
        RESOLVING_ID,
      );
    });
    await waitFor(() => {
      expect(
        view.result.current.find((item) => item.id === RESOLVING_ID)?.label,
      ).toBe("Some artifact paths are unavailable");
    });

    expect(
      view.result.current
        .filter((item) => item.id !== RESOLVING_ID)
        .map((item) => item.label),
    ).toEqual(["tickets / Ok"]);
    expect(spies.openTileIntoTargetGroup).not.toHaveBeenCalled();
  });

  it("shows the paths as resolving, with nothing to open, until the computer answers", async () => {
    spies.results = [file("tickets/late")];
    serve(
      new Map([
        ["tickets/late", artifactPath("t-late", "ticket", "Late", "confirmed")],
      ]),
    );
    const held = rig.questions.holdNext("resolvePaths");

    const view = mountArtifactsStep();
    search(view, "needle");
    await requestsSeen(1);

    await waitFor(() => {
      expect(labels(view)).toEqual(["Resolving artifact paths…"]);
    });
    act(() => {
      held.release({
        kind: "answer",
        paths: [
          {
            path: "tickets/late",
            resolved: artifactPath("t-late", "ticket", "Late", "confirmed"),
          },
        ],
      });
    });
    await waitFor(() => {
      expect(labels(view)).toEqual(["tickets / Late"]);
    });
  });

  it("does not open from an item captured before the confirmation changed", async () => {
    spies.results = [file("tickets/one")];
    serve(
      new Map([
        [
          "tickets/one",
          artifactPath("t-first", "ticket", "First", "confirmed"),
        ],
      ]),
    );

    const view = mountArtifactsStep();
    search(view, "needle");
    await waitFor(() => {
      expect(labels(view)).toEqual(["tickets / First"]);
    });
    const captured = leafOf(view, "tickets / First");

    act(() => {
      rig.lane.setIndexConfirmed(false);
    });
    serve(
      new Map([
        [
          "tickets/one",
          artifactPath("t-second", "ticket", "Second", "confirmed"),
        ],
      ]),
    );
    act(() => {
      rig.lane.setIndexConfirmed(true);
    });
    await waitFor(() => {
      expect(labels(view)).toEqual(["tickets / Second"]);
    });
    run(captured);

    expect(spies.openTileIntoTargetGroup).not.toHaveBeenCalled();
    run(leafOf(view, "tickets / Second"));
    expect(spies.openTileIntoTargetGroup).toHaveBeenCalledTimes(1);
    expect(spies.openTileIntoTargetGroup.mock.calls[0][0].ref.id).toBe(
      "t-second",
    );
  });

  it("does not open from an item captured before the result page was replaced", async () => {
    spies.results = [file("tickets/one")];
    serve(
      new Map([
        ["tickets/one", artifactPath("t-one", "ticket", "One", "confirmed")],
        ["tickets/two", artifactPath("t-two", "ticket", "Two", "confirmed")],
      ]),
    );

    const view = mountArtifactsStep();
    search(view, "needle");
    await waitFor(() => {
      expect(labels(view)).toEqual(["tickets / One"]);
    });
    const captured = leafOf(view, "tickets / One");

    spies.results = [file("tickets/two")];
    search(view, "needle two");
    await waitFor(() => {
      expect(labels(view)).toEqual(["tickets / Two"]);
    });
    run(captured);

    expect(spies.openTileIntoTargetGroup).not.toHaveBeenCalled();
  });

  it("answers the one queued request and opens in the new rank when an equivalent page replaces the ranking behind a coordinator blocker", async () => {
    const sorted = ["specs/overview", "tickets/alpha", "tickets/zeta"];
    const byPath = new Map([
      ["tickets/zeta", artifactPath("t-zeta", "ticket", "Zeta", "confirmed")],
      [
        "tickets/alpha",
        artifactPath("t-alpha", "ticket", "Alpha", "confirmed"),
      ],
      [
        "specs/overview",
        artifactPath("s-overview", "spec", "Overview", "confirmed"),
      ],
    ]);
    serve(byPath);
    spies.results = [
      file("tickets/zeta"),
      file("tickets/alpha"),
      file("specs/overview"),
    ];
    const blocker = rig.questions.holdNext("resolvePaths");
    const original = rig.questions.hostClient;
    const submitted = { count: 0 };
    // The injected requester is itself a Proxy that hands out fresh bound
    // methods, so a spy on its method property would be bypassed: observe
    // through a forwarding Proxy that is the Files hook's client instead.
    spies.hostClient = new Proxy(original, {
      get: (target, property, receiver) => {
        const value: unknown = Reflect.get(target, property, receiver);
        if (property !== "requestWithOptions" || typeof value !== "function")
          return value;
        return (...args: unknown[]): unknown => {
          if (args[0] === "epic.index.resolvePaths") submitted.count += 1;
          return Reflect.apply(value, target, args);
        };
      },
    });
    try {
      // The very batch the page will ask for holds the coordinator's slot.
      const direct = rig.questions.hostClient.request(
        "epic.index.resolvePaths",
        { epicId: EPIC_ID, paths: sorted },
      );
      await requestsSeen(1);

      const view = mountArtifactsStep();
      search(view, "needle");
      await waitFor(() => {
        expect(submitted.count).toBe(1);
      });
      expect(rig.questions.requests("resolvePaths")).toHaveLength(1);

      // The same files in a new order: an equivalent page, a new rank.
      spies.results = [
        file("specs/overview"),
        file("tickets/zeta"),
        file("tickets/alpha"),
      ];
      search(view, "needle");
      blocker.release({
        kind: "answer",
        paths: sorted.map((path) => ({
          path,
          resolved: byPath.get(path) ?? { result: "notFound" },
        })),
      });
      await direct;

      await waitFor(() => {
        expect(labels(view)).toEqual([
          "specs / Overview",
          "tickets / Zeta",
          "tickets / Alpha",
        ]);
      });
      expect(rig.questions.requests("resolvePaths")).toEqual([
        { epicId: EPIC_ID, paths: sorted },
        { epicId: EPIC_ID, paths: sorted },
      ]);
      run(view.result.current[0]);
      run(view.result.current[2]);

      expect(
        spies.openTileIntoTargetGroup.mock.calls.map((call) => call[0].ref.id),
      ).toEqual(["s-overview", "t-alpha"]);
    } finally {
      spies.hostClient = original;
    }
  });

  it("keeps a captured item shut, and asks for no hidden path on a renewed confirmation, while a failed search refetch shows its failure row over the last ready page", async () => {
    spies.results = [file("tickets/one")];
    serve(
      new Map([
        ["tickets/one", artifactPath("t-one", "ticket", "One", "confirmed")],
      ]),
    );

    const view = mountArtifactsStep();
    search(view, "needle");
    await waitFor(() => {
      expect(labels(view)).toEqual(["tickets / One"]);
    });
    const captured = leafOf(view, "tickets / One");
    expect(rig.questions.requests("resolvePaths")).toHaveLength(1);

    spies.searchFails = true;
    search(view, "needle");
    await waitFor(() => {
      expect(labels(view)).toEqual([
        "Artifact search is unavailable on this host",
      ]);
    });
    run(captured);
    expect(spies.openTileIntoTargetGroup).not.toHaveBeenCalled();

    act(() => {
      rig.lane.setIndexConfirmed(false);
    });
    act(() => {
      rig.lane.setIndexConfirmed(true);
    });
    await waitFor(() => {
      const session =
        getEpicSessionController().readArtifactIndexSession(EPIC_ID);
      expect(
        session === null ? null : epicIndexConfirmationOf(session),
      ).not.toBe(null);
    });
    await waitFor(() => {
      expect(rig.queryClient.isFetching()).toBe(0);
    });

    expect(rig.questions.requests("resolvePaths")).toHaveLength(1);
    run(captured);
    expect(spies.openTileIntoTargetGroup).not.toHaveBeenCalled();
  });
});

describe("the Files opener's Artifacts step on a task that reads its own artifacts", () => {
  beforeEach(() => {
    paletteQuery = "";
    spies.openTileIntoTargetGroup.mockClear();
    spies.results = [];
    spies.searchFails = false;
    rig = createIndexLaneRig({ epicId: EPIC_ID, tabId: TAB_ID, lane: false });
    spies.hostClient = rig.questions.hostClient;
  });

  afterEach(() => {
    cleanup();
    disposeIndexLaneRig();
    spies.hostClient = null;
  });

  it("asks the index nothing and shows no resolving notice", () => {
    spies.results = [file("tickets/one")];

    const view = mountArtifactsStep();
    serveWholeList(EPIC_ID);
    search(view, "needle");

    expect(rig.questions.allRequests()).toEqual([]);
    expect(view.result.current.map((item) => item.id)).not.toContain(
      RESOLVING_ID,
    );
  });
});
