/**
 * "Add image to artifact" for a task read through the artifact index lane: the
 * artifacts to choose from are the serving computer's title-search hits, asked
 * only while the lane holds the index as confirmed.
 */
import { QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { entryOf } from "@traycer-clients/shared/epic-lanes/__testing__/epic-index-fixtures";
import { FakeEpicIndexLane } from "@traycer-clients/shared/epic-lanes/__testing__/fake-epic-index-lane";
import { EPIC_INDEX_MAX_SEARCH_HITS } from "@traycer/protocol/host/epic/index-questions";
import { AddImageToArtifactButton } from "@/components/artifacts/add-image-to-artifact-button";
import {
  createFakeEpicIndexQuestions,
  type FakeEpicIndexQuestions,
} from "@/lib/host/test-support/fake-epic-index-questions";
import { resetFakeDurableStreamTransports } from "@/lib/host/test-support/fake-durable-stream-transport";
import { __resetEpicParkingForTests } from "@/lib/epics/epic-parking";
import { createAppQueryClient } from "@/lib/query-client";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import {
  fakeArtifactIndexLaneSource,
  setTestArtifactIndexLane,
  setTestEpicSessionHostClientResolver,
} from "@/lib/registries/test-support/epic-session-controller-test-support";
import { TestEpicSessionTab } from "@/lib/registries/test-support/test-epic-session-tab";
import { useMaybeOpenEpicHandle } from "@/providers/use-open-epic-handle";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";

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
vi.mock("@/hooks/artifacts/use-artifact-image-operations", () => ({
  useArtifactImageOperations: () => ({
    supported: true,
    client: null,
    prepareBytes: vi.fn(),
    prepareRemote: vi.fn(),
    commit: vi.fn(),
    abort: vi.fn(),
  }),
}));

vi.mock("@/lib/epic-selectors", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/epic-selectors")>()),
  useEpicArtifactRecords: () => [
    { id: "own-spec", name: "Own spec", type: "spec" },
    { id: "own-page", name: "Own page", type: "html" },
  ],
}));

const EPIC_ID = "epic-add-image-lane";
const MARKDOWN_KINDS = ["review", "spec", "story", "ticket"];

let lane: FakeEpicIndexLane;
let questions: FakeEpicIndexQuestions;

/**
 * Hits for `titles`, in the order given. `updatedAt` rises down the list, so a
 * recency sort or a title sort would reorder them.
 */
function answerWith(titles: ReadonlyArray<string>): void {
  questions.answer("searchTitles", {
    kind: "answer",
    hits: titles.map((title, index) => ({
      artifact: entryOf(`id-${title}`, { title, updatedAt: index + 1 })
        .artifact,
      ancestors: [],
    })),
    nextCursor: null,
  });
}

/** The button reads the open task's handle, which the session supplies once it is up. */
function WhenSessionIsUp(props: { readonly children: ReactNode }): ReactNode {
  return useMaybeOpenEpicHandle() === null ? null : props.children;
}

function mount(withLane: boolean): void {
  const queryClient = createAppQueryClient();
  questions = createFakeEpicIndexQuestions(queryClient);
  setTestEpicSessionHostClientResolver(() => questions.hostClient);
  if (withLane) setTestArtifactIndexLane(fakeArtifactIndexLaneSource(lane));
  render(
    <QueryClientProvider client={queryClient}>
      <TestEpicSessionTab epicId={EPIC_ID} tabId="tab-add-image-lane">
        <WhenSessionIsUp>
          <AddImageToArtifactButton
            source={{ kind: "client", url: "blob:http://localhost/img" }}
            alt="from chat"
            className={undefined}
          />
        </WhenSessionIsUp>
      </TestEpicSessionTab>
    </QueryClientProvider>,
  );
}

const FAR_PAST_ANY_RETRY_MS = 10 * 60_000;

async function settle(ms: number): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

async function openPicker(): Promise<void> {
  fireEvent.click(
    screen.getByRole("button", { name: /add image to artifact/i }),
  );
  await settle(0);
}

/** The braille frames the picker's spinner draws. */
function showsSpinner(): boolean {
  return /[\u2800-\u28FF]/.test(screen.getByRole("dialog").textContent);
}

function listedTitles(): string[] {
  return screen
    .getAllByRole("button")
    .map((button) => button.textContent)
    .filter((text) => text !== "" && !/add image/i.test(text));
}

function type(query: string): void {
  fireEvent.change(
    screen.getByRole("searchbox", { name: "Search artifacts" }),
    {
      target: { value: query },
    },
  );
}

describe("AddImageToArtifactButton on the index lane", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    window.localStorage.clear();
    __getOpenEpicRegistryForTests().disposeAll();
    __resetEpicParkingForTests();
    resetFakeDurableStreamTransports();
    lane = new FakeEpicIndexLane({ autoConnect: true, mode: "sync" });
  });
  afterEach(() => {
    cleanup();
    setTestEpicSessionHostClientResolver(null);
    __getOpenEpicRegistryForTests().disposeAll();
    useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
    __resetEpicParkingForTests();
    useSelectionAuthorityStore.getState().reset();
    vi.useRealTimers();
  });

  it("asks nothing and spins until the lane holds the index confirmed, then asks once for the first page", async () => {
    lane.setIndexConfirmed(false);
    mount(true);
    answerWith(["Alpha"]);
    await settle(0);
    await openPicker();
    await settle(FAR_PAST_ANY_RETRY_MS);

    expect(questions.requests("searchTitles")).toEqual([]);
    expect(showsSpinner()).toBe(true);

    act(() => lane.setIndexConfirmed(true));
    await settle(0);

    expect(questions.requests("searchTitles")).toEqual([
      {
        epicId: EPIC_ID,
        query: "",
        kinds: MARKDOWN_KINDS,
        limit: EPIC_INDEX_MAX_SEARCH_HITS,
        cursor: null,
      },
    ]);
    expect(showsSpinner()).toBe(false);
  });

  it("lists the hits in the order the serving computer gave them", async () => {
    mount(true);
    answerWith(["Zeta", "Alpha", "Mid"]);
    await settle(0);
    await openPicker();

    expect(listedTitles()).toEqual(["Zeta", "Alpha", "Mid"]);
  });

  it("names a hit by its display title", async () => {
    mount(true);
    answerWith([""]);
    await settle(0);
    await openPicker();

    expect(listedTitles()).toEqual(["Untitled spec"]);
  });

  it("sends what the person typed once typing pauses, and lists its hits", async () => {
    mount(true);
    answerWith(["Alpha"]);
    await settle(0);
    await openPicker();
    answerWith(["Alphabet", "Alpine"]);
    type("al");
    await settle(100);

    expect(questions.requests("searchTitles")).toHaveLength(1);

    await settle(200);

    expect(questions.requests("searchTitles")).toHaveLength(2);
    expect(questions.requests("searchTitles")[1]).toEqual({
      epicId: EPIC_ID,
      query: "al",
      kinds: MARKDOWN_KINDS,
      limit: EPIC_INDEX_MAX_SEARCH_HITS,
      cursor: null,
    });
    await settle(1_000);

    expect(listedTitles()).toEqual(["Alphabet", "Alpine"]);
  });

  it("starts the next opening with an empty search", async () => {
    mount(true);
    answerWith(["Alpha"]);
    await settle(0);
    await openPicker();
    type("al");
    await settle(300);
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    await settle(0);
    await openPicker();

    const field = screen.getByRole("searchbox", { name: "Search artifacts" });
    expect(field).toHaveProperty("value", "");
  });

  it("says no artifacts are available when an empty search has no hits", async () => {
    mount(true);
    answerWith([]);
    await settle(0);
    await openPicker();

    expect(screen.getByText("No artifacts available.")).toBeTruthy();
  });

  it("says nothing matches when a typed search has no hits", async () => {
    mount(true);
    answerWith(["Alpha"]);
    await settle(0);
    await openPicker();
    answerWith([]);
    type("zzz");
    await settle(200);
    await settle(1_000);

    expect(screen.getByText("No matching artifacts.")).toBeTruthy();
    expect(screen.queryByText("No artifacts available.")).toBeNull();
  });

  it("says the artifacts could not be loaded when the question fails", async () => {
    mount(true);
    questions.fail("searchTitles", "the index is gone");
    await settle(0);
    await openPicker();
    await settle(FAR_PAST_ANY_RETRY_MS);

    expect(screen.getByText("Couldn’t load artifacts.")).toBeTruthy();
    expect(showsSpinner()).toBe(false);
  });

  describe.each(["notOpen", "loading"] as const)(
    "an `unavailable` answer (%s)",
    (reason) => {
      it("waits, asks again only when the lane stops and resumes holding the index, and never loops", async () => {
        mount(true);
        questions.answer("searchTitles", { kind: "unavailable", reason });
        await settle(0);
        await openPicker();

        expect(showsSpinner()).toBe(true);
        expect(questions.requests("searchTitles")).toHaveLength(1);

        await settle(FAR_PAST_ANY_RETRY_MS);

        expect(questions.requests("searchTitles")).toHaveLength(1);
        expect(showsSpinner()).toBe(true);

        act(() => lane.setIndexConfirmed(false));
        await settle(FAR_PAST_ANY_RETRY_MS);

        expect(questions.requests("searchTitles")).toHaveLength(1);

        act(() => lane.setIndexConfirmed(true));
        await settle(0);

        expect(questions.requests("searchTitles")).toHaveLength(2);

        await settle(FAR_PAST_ANY_RETRY_MS);

        expect(questions.requests("searchTitles")).toHaveLength(2);
        expect(showsSpinner()).toBe(true);
      });
    },
  );

  describe.each(["notOpen", "loading"] as const)(
    "an `unavailable` answer (%s) is stale at once",
    (reason) => {
      it("is asked again when the lane resumes holding the index right after it", async () => {
        mount(true);
        questions.answer("searchTitles", { kind: "unavailable", reason });
        await settle(0);
        await openPicker();
        act(() => lane.setIndexConfirmed(false));
        await settle(0);
        act(() => lane.setIndexConfirmed(true));
        await settle(0);

        expect(questions.requests("searchTitles")).toHaveLength(2);
      });
    },
  );

  it("lists the hits once the question that was unavailable is asked again and answers", async () => {
    mount(true);
    questions.answer("searchTitles", {
      kind: "unavailable",
      reason: "loading",
    });
    await settle(0);
    await openPicker();
    answerWith(["Alpha"]);
    act(() => lane.setIndexConfirmed(false));
    await settle(0);
    act(() => lane.setIndexConfirmed(true));
    await settle(0);

    expect(listedTitles()).toEqual(["Alpha"]);
  });

  it("without an index session lists the task's own markdown artifacts, with no search field and no index question", async () => {
    mount(false);
    answerWith(["Indexed"]);
    await settle(0);
    await openPicker();
    await settle(FAR_PAST_ANY_RETRY_MS);

    expect(listedTitles()).toEqual(["Own spec"]);
    expect(screen.queryByRole("searchbox")).toBeNull();
    expect(questions.allRequests()).toEqual([]);
  });
});
