/**
 * `SearchRunView`'s artifact target for a task read through the index lane,
 * under a real task session served by the fake lane. Text hits come from the
 * (mocked) `workspace.searchText` mirror search; what a hit names, and whether
 * it opens, is `epic.index.resolvePaths` on the serving computer alone.
 */
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { WorkspaceSearchTextMatch } from "@traycer/protocol/host/workspace/unary-schemas";
import type { EpicIndexResolvedPath } from "@traycer/protocol/host/epic/index-questions";
import { Command, CommandList } from "@/components/ui/command";
import { SearchRunView } from "@/components/epic-canvas/canvas/search-run-view";
import { PaletteQueryProvider } from "@/lib/commands/palette-query-context";
import type { CommandContext } from "@/lib/commands/types";
import type { OpenTileIntoTargetGroupArgs } from "@/lib/commands/actions/open-into-target";
import { UNKNOWN_HOST_PLACEHOLDER } from "@/lib/host/constants";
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

const EPIC_ID = "epic-search-run";
const TAB_ID = "tab-search-run";

const spies = vi.hoisted(() => ({
  openTileIntoTargetGroup: vi.fn<(args: OpenTileIntoTargetGroupArgs) => void>(),
  toast: vi.fn<(message: string) => void>(),
  // What the mocked mirror text search returns for the artifact source.
  results: [] as ReadonlyArray<WorkspaceSearchTextMatch>,
  hostClient: null as HostClient<import("@/lib/host").HostRpcRegistry> | null,
}));

vi.mock("@/lib/commands/actions", () => ({
  openTileIntoTargetGroup: spies.openTileIntoTargetGroup,
}));
vi.mock("sonner", () => ({ toast: (message: string) => spies.toast(message) }));
vi.mock("@/hooks/workspace/use-workspace-search-text-query", () => ({
  useWorkspaceSearchText: () => ({
    data: {
      epicId: EPIC_ID,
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

function hit(relPath: string, lineNumber: number): WorkspaceSearchTextMatch {
  return {
    relPath,
    lineNumber,
    column: 1,
    preview: { text: `${relPath} line ${lineNumber}`, ranges: [] },
  };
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

function renderView(): void {
  render(
    <rig.Wrapper>
      <Command shouldFilter={false}>
        <PaletteQueryProvider value="needle">
          <CommandList>
            <SearchRunView target={{ kind: "artifact" }} ctx={CTX} />
          </CommandList>
        </PaletteQueryProvider>
      </Command>
    </rig.Wrapper>,
  );
}

function servingHostId(): string | null {
  const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
  return handle === null ? null : getEpicSessionHandleHostId(handle);
}

function clickRow(index: number): void {
  fireEvent.click(screen.getAllByRole("option")[index]);
}

async function requestsSeen(count: number): Promise<void> {
  await waitFor(() => {
    expect(rig.questions.requests("resolvePaths")).toHaveLength(count);
  });
}

describe("SearchRunView's artifact target on a task read through the index lane", () => {
  beforeEach(() => {
    spies.openTileIntoTargetGroup.mockClear();
    spies.toast.mockClear();
    spies.results = [];
    rig = createIndexLaneRig({ epicId: EPIC_ID, tabId: TAB_ID, lane: true });
    spies.hostClient = rig.questions.hostClient;
  });

  afterEach(() => {
    cleanup();
    disposeIndexLaneRig();
    spies.hostClient = null;
  });

  it("asks once for the sorted distinct paths of every hit, repeats and other paths alike", async () => {
    spies.results = [
      hit("tickets/zeta", 4),
      hit("tickets/alpha", 1),
      hit("tickets/zeta", 9),
      hit("specs/overview", 2),
    ];
    serve(
      new Map([
        [
          "tickets/alpha",
          artifactPath("t-alpha", "ticket", "Alpha", "confirmed"),
        ],
        ["tickets/zeta", artifactPath("t-zeta", "ticket", "Zeta", "confirmed")],
        [
          "specs/overview",
          artifactPath("s-overview", "spec", "Overview", "confirmed"),
        ],
      ]),
    );

    renderView();
    await screen.findAllByText("Zeta");

    expect(rig.questions.requests("resolvePaths")).toEqual([
      {
        epicId: EPIC_ID,
        paths: ["specs/overview", "tickets/alpha", "tickets/zeta"],
      },
    ]);
    expect(screen.getAllByRole("option")).toHaveLength(4);
  });

  it.each(["confirmed", "local"] as const)(
    "shows the %s row's indexed title and opens the returned ID on the serving computer",
    async (naming) => {
      spies.results = [hit("tickets/one", 3), hit("specs/blank", 5)];
      serve(
        new Map([
          [
            "tickets/one",
            artifactPath("ticket-one", "ticket", "Indexed live title", naming),
          ],
          ["specs/blank", artifactPath("spec-blank", "spec", "", naming)],
        ]),
      );

      renderView();
      await screen.findByText("Indexed live title");
      // The opener can only stamp the host the session was stamped with.
      expect(servingHostId()).toBe(mockLocalHostEntry.hostId);
      expect(servingHostId()).not.toBe(UNKNOWN_HOST_PLACEHOLDER);

      // Options follow the hits' order, not the sorted request's.
      clickRow(0);
      clickRow(1);

      expect(spies.toast).not.toHaveBeenCalled();
      expect(spies.openTileIntoTargetGroup).toHaveBeenCalledTimes(2);
      expect(spies.openTileIntoTargetGroup.mock.calls[0][0]).toMatchObject({
        tabId: TAB_ID,
        groupId: "group-1",
        ref: {
          id: "ticket-one",
          type: "ticket",
          name: "Indexed live title",
          hostId: servingHostId(),
        },
      });
      expect(spies.openTileIntoTargetGroup.mock.calls[1][0]).toMatchObject({
        ref: {
          id: "spec-blank",
          type: "spec",
          name: "Untitled spec",
          hostId: servingHostId(),
        },
      });
    },
  );

  it.each([
    {
      result: { result: "notFound" },
      message: "Couldn’t open artifact — it may have moved or been deleted.",
    },
    {
      result: { result: "ambiguous" },
      message: "More than one artifact matches this path.",
    },
    {
      result: { result: "unconfirmed" },
      message: "Couldn’t resolve this artifact path yet.",
    },
  ] satisfies ReadonlyArray<{
    readonly result: EpicIndexResolvedPath;
    readonly message: string;
  }>)(
    "says so, and opens nothing, for a $result.result path",
    async ({ result, message }) => {
      spies.results = [hit("tickets/other", 1), hit("tickets/subject", 2)];
      serve(
        new Map([
          [
            "tickets/other",
            artifactPath("t-other", "ticket", "Resolved sibling", "confirmed"),
          ],
          ["tickets/subject", result],
        ]),
      );

      renderView();
      await screen.findByText("Resolved sibling");
      clickRow(1);

      expect(spies.toast).toHaveBeenCalledTimes(1);
      expect(spies.toast).toHaveBeenCalledWith(message);
      expect(spies.openTileIntoTargetGroup).not.toHaveBeenCalled();
    },
  );

  it("cannot open a held answer once the index loses its confirmation", async () => {
    spies.results = [hit("tickets/held", 1)];
    serve(
      new Map([
        [
          "tickets/held",
          artifactPath("t-held", "ticket", "Held title", "confirmed"),
        ],
      ]),
    );
    const held = rig.questions.holdNext("resolvePaths");

    renderView();
    await requestsSeen(1);
    act(() => {
      rig.lane.setIndexConfirmed(false);
    });
    await act(async () => {
      held.release({
        kind: "answer",
        paths: [
          {
            path: "tickets/held",
            resolved: artifactPath(
              "t-held",
              "ticket",
              "Held title",
              "confirmed",
            ),
          },
        ],
      });
      await waitFor(() => {
        expect(rig.queryClient.isFetching()).toBe(0);
      });
    });

    expect(screen.queryByText("Held title")).toBeNull();
    clickRow(0);

    expect(spies.toast).toHaveBeenCalledWith(
      "Couldn’t resolve this artifact path yet.",
    );
    expect(spies.openTileIntoTargetGroup).not.toHaveBeenCalled();
  });

  it("opens only what the restored confirmation answered, never the held answer from before", async () => {
    spies.results = [hit("tickets/held", 1)];
    serve(
      new Map([
        [
          "tickets/held",
          artifactPath("t-current", "ticket", "Current title", "confirmed"),
        ],
      ]),
    );
    const held = rig.questions.holdNext("resolvePaths");

    renderView();
    await requestsSeen(1);
    act(() => {
      rig.lane.setIndexConfirmed(false);
    });
    act(() => {
      rig.lane.setIndexConfirmed(true);
    });
    await screen.findByText("Current title");
    await act(async () => {
      held.release({
        kind: "answer",
        paths: [
          {
            path: "tickets/held",
            resolved: artifactPath(
              "t-stale",
              "ticket",
              "Stale title",
              "confirmed",
            ),
          },
        ],
      });
      await waitFor(() => {
        expect(rig.queryClient.isFetching()).toBe(0);
      });
    });

    expect(screen.queryByText("Stale title")).toBeNull();
    clickRow(0);

    expect(spies.openTileIntoTargetGroup).toHaveBeenCalledTimes(1);
    expect(spies.openTileIntoTargetGroup.mock.calls[0][0].ref.id).toBe(
      "t-current",
    );
  });
});

describe("SearchRunView's artifact target on a task that reads its own artifacts", () => {
  beforeEach(() => {
    spies.openTileIntoTargetGroup.mockClear();
    spies.toast.mockClear();
    spies.results = [];
    rig = createIndexLaneRig({ epicId: EPIC_ID, tabId: TAB_ID, lane: false });
    spies.hostClient = rig.questions.hostClient;
  });

  afterEach(() => {
    cleanup();
    disposeIndexLaneRig();
    spies.hostClient = null;
  });

  it("asks the index nothing and keeps the projection's refusal for a path it does not hold", async () => {
    spies.results = [hit("tickets/gone", 1)];

    renderView();
    serveWholeList(EPIC_ID);
    await screen.findByRole("option");
    clickRow(0);

    expect(rig.questions.allRequests()).toEqual([]);
    expect(spies.toast).toHaveBeenCalledWith("Couldn’t open artifact.");
    expect(spies.openTileIntoTargetGroup).not.toHaveBeenCalled();
  });
});
