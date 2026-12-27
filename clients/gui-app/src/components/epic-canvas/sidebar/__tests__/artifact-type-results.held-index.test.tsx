/**
 * The Type filter's flat results while the task's index is held: the
 * controller withdraws the active session and keeps the display one. The page
 * the person was on stays, with the same hits.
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
import type { ReactNode } from "react";
import { entryOf } from "@traycer-clients/shared/epic-lanes/__testing__/epic-index-fixtures";
import {
  createAttestedIndexLaneRig,
  disposeIndexLaneRig,
  type IndexLaneRig,
} from "@/lib/host/test-support/index-lane-session-rig";
import { getEpicSessionController } from "@/lib/registries/epic-session-controller";
import { TestEpicSessionTab } from "@/lib/registries/test-support/test-epic-session-tab";
import {
  clearArtifactTypeFilters,
  toggleArtifactKindInAct,
  useTypeResultsView,
} from "../test-support/artifact-type-filter-fixture";
import { ArtifactTypePage } from "../epic-sidebar-artifact-type-results";

const EPIC_ID = "epic-type-held";
const TAB_ID = "tab-type-held";
const OTHER_EPIC_ID = "epic-type-held-other";

const hostClientFor = vi.hoisted(() => ({
  current: null as
    | import("@traycer-clients/shared/host-client/host-client").HostClient<
        import("@/lib/host").HostRpcRegistry
      >
    | null,
}));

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

let rig: IndexLaneRig;

function TypePage({ epicId }: { readonly epicId: string }): ReactNode {
  const { results } = useTypeResultsView(epicId);
  return (
    <ArtifactTypePage page={results}>
      {results.results.map((hit) => (
        <p key={hit.artifactId}>{hit.title}</p>
      ))}
    </ArtifactTypePage>
  );
}

function view(epicId: string) {
  return (
    <QueryClientProvider client={rig.queryClient}>
      <TestEpicSessionTab epicId={epicId} tabId={`${TAB_ID}-${epicId}`}>
        <TypePage epicId={epicId} />
      </TestEpicSessionTab>
    </QueryClientProvider>
  );
}

function answerPage(ids: readonly string[], nextCursor: string | null) {
  return {
    kind: "answer" as const,
    hits: ids.map((id) => ({
      artifact: entryOf(id, { kind: "spec", title: `Title ${id}` }).artifact,
      ancestors: [],
    })),
    nextCursor,
  };
}

function buttonDisabled(name: "Previous" | "Next"): boolean | null {
  const button = screen.queryByRole("button", { name });
  return button === null ? null : button.hasAttribute("disabled");
}

/** What the page draws: its hits, its Previous button and its spinner. */
function drawn() {
  return {
    titles: screen.queryAllByText(/^Title /).map((row) => row.textContent),
    offPageOne: screen.queryByRole("button", { name: "Previous" }) !== null,
    loading: screen.queryByText("Loading artifacts…") !== null,
  };
}

const PAGE_TWO = {
  titles: ["Title c", "Title d"],
  offPageOne: true,
  loading: false,
};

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

/** Page one is a and b, page two c and d, with a page after it. */
function servePages(): void {
  rig.questions.answer("searchTitles", (request) =>
    request.cursor === "page-2"
      ? answerPage(["c", "d"], "page-3")
      : answerPage(["a", "b"], "page-2"),
  );
}

async function drawPageTwo(): Promise<RenderResult> {
  servePages();
  toggleArtifactKindInAct(EPIC_ID, "spec");
  const drawn_ = render(view(EPIC_ID));
  await screen.findByText("Title a");
  fireEvent.click(screen.getByRole("button", { name: "Next" }));
  await screen.findByText("Title c");
  return drawn_;
}

function asks() {
  return rig.questions.requests("searchTitles");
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

describe("the Type filter's results while the index is held", () => {
  beforeEach(() => {
    rig = createAttestedIndexLaneRig({ epicId: EPIC_ID, tabId: TAB_ID });
    hostClientFor.current = rig.questions.hostClient;
    clearArtifactTypeFilters([EPIC_ID, OTHER_EPIC_ID]);
  });

  afterEach(() => {
    cleanup();
    clearArtifactTypeFilters([EPIC_ID, OTHER_EPIC_ID]);
    disposeIndexLaneRig();
    hostClientFor.current = null;
  });

  it.each([
    {
      hold: "loses its standing",
      start: () => rig.lane.setIndexConfirmed(false),
    },
    { hold: "loses its subscription", start: () => rig.lane.session.drop() },
  ])("keeps the second page's hits when the index $hold", async ({ start }) => {
    rig.questions.answer("searchTitles", (request) =>
      request.cursor === "page-2"
        ? answerPage(["c", "d"], "page-3")
        : answerPage(["a", "b"], "page-2"),
    );
    toggleArtifactKindInAct(EPIC_ID, "spec");
    render(view(EPIC_ID));
    await screen.findByText("Title a");
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    await screen.findByText("Title c");
    expect(drawn()).toEqual(PAGE_TWO);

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

    expect(drawn()).toEqual(PAGE_TWO);
    expect(buttonDisabled("Previous")).toBe(true);
    expect(buttonDisabled("Next")).toBe(true);
  });

  it("waits, and asks nothing more, when the hold starts before the first answer", async () => {
    const first = rig.questions.holdNext("searchTitles");
    toggleArtifactKindInAct(EPIC_ID, "spec");
    render(view(EPIC_ID));
    await waitFor(() => {
      expect(asks()).toHaveLength(1);
    });

    await hold();
    await act(async () => {
      first.release(answerPage(["a"], null));
      await waitFor(() => {
        expect(rig.queryClient.isFetching()).toBe(0);
      });
    });

    expect(drawn()).toEqual({ titles: [], offPageOne: false, loading: true });
    expect(asks()).toHaveLength(1);
  });

  it("asks nothing from the disabled page buttons during a hold", async () => {
    await drawPageTwo();
    await hold();
    const before = asks().length;

    fireEvent.click(screen.getByRole("button", { name: "Previous" }));
    fireEvent.click(screen.getByRole("button", { name: "Next" }));

    expect(drawn()).toEqual(PAGE_TWO);
    expect(asks()).toHaveLength(before);
  });

  it("keeps the page, and asks once, until the new answer replaces it", async () => {
    await drawPageTwo();
    await hold();
    const before = asks().length;
    const next = rig.questions.holdNext("searchTitles");

    standAgain();
    await waitFor(() => {
      expect(asks()).toHaveLength(before + 1);
    });

    expect(drawn()).toEqual(PAGE_TWO);
    await act(async () => {
      next.release(answerPage(["new"], null));
      await Promise.resolve();
    });
    await screen.findByText("Title new");
    expect(drawn().titles).toEqual(["Title new"]);
    expect(asks()).toHaveLength(before + 1);
  });

  it("goes to the first page when its cursor has expired by the time the index stands", async () => {
    await drawPageTwo();
    await hold();
    rig.questions.answer("searchTitles", (request) =>
      request.cursor === null
        ? answerPage(["first"], null)
        : { kind: "cursorExpired" },
    );

    standAgain();

    await screen.findByText("Title first");
    expect(drawn().titles).toEqual(["Title first"]);
    expect(asks().at(-1)).toMatchObject({ cursor: null });
  });

  it("never shows one kind's hits for another chosen during a hold", async () => {
    await drawPageTwo();
    await hold();
    const before = asks().length;

    toggleArtifactKindInAct(EPIC_ID, "ticket");

    expect(drawn().titles).toEqual([]);
    expect(asks()).toHaveLength(before);
  });

  it("drops the hits at another authority epoch, and never brings them back", async () => {
    await drawPageTwo();
    await hold();

    act(() => {
      rig.lane.changeAuthorityEpoch("epoch-2");
    });
    await waitFor(() => {
      expect(drawn().titles).toEqual([]);
    });

    const first = rig.questions.holdNext("searchTitles");
    const second = rig.questions.holdNext("searchTitles");
    const before = asks().length;
    act(() => {
      rig.serveCurrentEpoch();
    });
    standAgain();
    await waitFor(() => {
      expect(asks().length).toBeGreaterThan(before);
    });
    expect(drawn().titles).toEqual([]);

    await act(async () => {
      first.release(answerPage(["epoch"], null));
      second.release(answerPage(["epoch"], null));
      await Promise.resolve();
    });
    await screen.findByText("Title epoch");
    expect(drawn().titles).toEqual(["Title epoch"]);
  });

  it("drops the hits once access to the task is lost", async () => {
    await drawPageTwo();
    await hold();

    act(() => {
      loseAccess();
    });

    await waitFor(() => {
      expect(drawn().titles).toEqual([]);
    });
  });

  it("never shows one task's hits for another", async () => {
    const page = await drawPageTwo();
    toggleArtifactKindInAct(OTHER_EPIC_ID, "spec");
    await hold();
    rig.questions.answer("searchTitles", (request) =>
      request.epicId === OTHER_EPIC_ID
        ? answerPage(["other"], null)
        : answerPage(["a"], null),
    );

    page.rerender(view(OTHER_EPIC_ID));
    expect(drawn().titles).toEqual([]);
    standAgain();
    await screen.findByText("Title other");
    expect(drawn().titles).toEqual(["Title other"]);

    act(() => {
      rig.lane.setIndexConfirmed(false);
    });
    await expectHeld(OTHER_EPIC_ID);
    page.rerender(view(EPIC_ID));

    expect(screen.queryByText("Title other")).toBeNull();
  });

  it.each([
    {
      failure: "a failed request",
      settle: () => rig.questions.fail("searchTitles", "the computer failed"),
      look: "Couldn’t load artifacts.",
    },
    {
      failure: "an unavailable answer",
      settle: () =>
        rig.questions.answer("searchTitles", {
          kind: "unavailable",
          reason: "notOpen",
        }),
      look: "Artifacts aren’t available yet.",
    },
  ])(
    "drops the kept hits once $failure settles the new ask",
    async ({ settle, look }) => {
      await drawPageTwo();
      await hold();
      settle();

      standAgain();

      await screen.findByText(look, undefined, { timeout: 10_000 });
      expect(drawn().titles).toEqual([]);
    },
  );
});
