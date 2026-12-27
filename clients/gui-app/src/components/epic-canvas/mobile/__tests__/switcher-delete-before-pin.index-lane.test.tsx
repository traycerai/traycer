/**
 * The phone's Delete and Rename on a browsed or found artifact row, pressed
 * before the row's pin has an answer or left open across a hold. Neither waits
 * for the pin: Delete acts on its summary, Rename once the index stands. Delete
 * names the row once the index answers its title. The real list, row menu and
 * dialogs on a task read through the index lane.
 */
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { useLayoutEffect, useState, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  SORT_BY_NAME,
  entryOf,
  markerOf,
} from "@traycer-clients/shared/epic-lanes/__testing__/epic-index-fixtures";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { AUTHENTICATED_USER_FIXTURE_ID } from "@traycer-clients/shared/test-fixtures/authenticated-user";
import {
  recordNegotiatedHostMethods,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { DEFAULT_TRANSPORT_RETRY_POLICY } from "@traycer-clients/shared/host-transport/retrying-messenger";
import type { EpicIndexSearchTitlesResponse } from "@traycer/protocol/host/epic/index-questions";
import { SwitcherArtifactsList } from "@/components/epic-canvas/mobile/switcher-artifacts-list";
import {
  holdRenames,
  isDisabled,
  NO_DESCENDANTS,
  type RenameComputer,
} from "@/components/epic-canvas/sidebar/test-support/index-lane-artifacts-section";
import { openSeededArtifactStore } from "@/components/epic-canvas/sidebar/test-support/artifact-tree-store-fixture";
import type { ArtifactSearchResults } from "@/components/epic-canvas/sidebar/use-artifact-search-results";
import {
  createAttestedIndexLaneRig,
  disposeIndexLaneRig,
  type IndexLaneRig,
} from "@/lib/host/test-support/index-lane-session-rig";
import {
  EpicSessionContext,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import { confirmedLevelArtifact } from "@/stores/epics/artifact-index/artifact-index-store";
import { listedArtifactsOf } from "@/lib/registries/artifact-record-port";
import type { ArtifactIndexSession } from "@/stores/epics/artifact-index/artifact-index-session";
import { getEpicSessionController } from "@/lib/registries/epic-session-controller";
import { useMaybeOpenEpicHandle } from "@/providers/use-open-epic-handle";
import { useArtifactIndexDisplaySession } from "@/stores/epics/artifact-index/artifact-index-session-context";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useLeftPanelStore } from "@/stores/epics/left-panel-store";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";
import type { OpenedStoreForTest } from "@/stores/epics/open-epic/test-support/open-store-for-test";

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
const holder = vi.hoisted(() => ({
  search: null as ArtifactSearchResults | null,
}));
vi.mock(
  "@/components/epic-canvas/sidebar/use-artifact-search-results",
  async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    useArtifactSearchResults: (): ArtifactSearchResults => {
      if (holder.search === null) throw new Error("no search fixture");
      return holder.search;
    },
  }),
);
vi.mock("@/hooks/epic/use-deleted-artifacts-available", () => ({
  useDeletedArtifactsAvailable: () => false,
}));
vi.mock("@/lib/host", () => ({
  useHostBinding: () => null,
  useAuthService: () => ({
    revalidateCurrentContext: () => Promise.resolve({ kind: "valid" as const }),
  }),
}));
const hostClientFor = vi.hoisted(() => ({
  current: null as
    | import("@traycer-clients/shared/host-client/host-client").HostClient<
        import("@/lib/host").HostRpcRegistry
      >
    | null,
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
  useEffectiveHostId: () => mockLocalHostEntry.hostId,
  useDerivedEffectiveHostId: () => mockLocalHostEntry.hostId,
}));

const EPIC_ID = "epic-switcher-delete-pin";
const TAB_ID = "tab-switcher-delete-pin";
const TARGET = "far-1";

const INACTIVE_SEARCH: ArtifactSearchResults = {
  searchActive: false,
  scopeNotice: null,
  results: [],
  response: null,
  computerNeeded: false,
  isUnsupported: false,
  isError: false,
  isFetching: false,
  refetch: () => {},
};

function searchFinds(): void {
  const results = [
    {
      artifactId: TARGET,
      kind: "ticket" as const,
      title: "Far ticket",
      status: 0,
      relativePath: "far-1.md",
      breadcrumb: [],
      sources: ["title" as const],
      score: 1,
      snippets: [],
    },
  ];
  holder.search = {
    ...INACTIVE_SEARCH,
    searchActive: true,
    results,
    response: { results, outcome: "ready", truncated: false },
  };
}

function typeAnswer(title: string): EpicIndexSearchTitlesResponse {
  return {
    kind: "answer",
    hits: [
      {
        artifact: entryOf(TARGET, { kind: "ticket", title }).artifact,
        ancestors: [],
      },
    ],
    nextCursor: null,
  };
}

function typeFilterFinds(): void {
  rig.questions.answer("searchTitles", typeAnswer("Far ticket"));
  act(() => {
    useLeftPanelStore.getState().toggleArtifactKind(EPIC_ID, "ticket");
  });
}

let rig: IndexLaneRig;
let handle: OpenedStoreForTest | null = null;
/** The store of the task `TaskList` draws. */
let task: OpenEpicStoreHandle | null = null;

function confirmButton(): HTMLElement {
  return within(screen.getByRole("dialog")).getByTestId("confirm-action");
}

beforeEach(() => {
  holder.search = INACTIVE_SEARCH;
  toasts.messages.length = 0;
  handle = openSeededArtifactStore(EPIC_ID, [], null);
  rig = createAttestedIndexLaneRig({ epicId: EPIC_ID, tabId: TAB_ID });
  handleHostIds.set(handle, mockLocalHostEntry.hostId);
  hostClientFor.current = rig.questions.hostClient;
  recordNegotiatedHostMethods(mockLocalHostEntry.hostId, [
    "epic.index.deleteSubtree",
    "epic.deleteArtifact",
  ]);
  // Nested, so that no level the task holds lists it.
  rig.lane.upsert([
    entryOf("p-1", { kind: "spec", title: "Parent" }),
    entryOf(TARGET, { kind: "ticket", title: "Far ticket", parentId: "p-1" }),
  ]);
  rig.questions.answer("summarizeSubtrees", ({ selection }) => ({
    kind: "answer",
    subtrees: selection.include.map((artifactId) => ({
      artifactId,
      subtreeToken: "token-far",
      selected: 1,
    })),
    notLive: [],
    selectedByKind: { ...NO_DESCENDANTS, ticket: selection.include.length },
    descendantsByKind: NO_DESCENDANTS,
    nextCursor: null,
  }));
  rig.questions.answer("deleteSubtree", {
    outcome: "deleted",
    descendantsByKind: NO_DESCENDANTS,
  });
});

afterEach(() => {
  resetNegotiatedManifests();
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  useLeftPanelStore.getState().clearArtifactTypeFilter(EPIC_ID);
  hostClientFor.current = null;
  handle?.dispose();
  handle = null;
  disposeIndexLaneRig();
});

describe("the phone's Delete on an artifact row", () => {
  async function drawResult(find: () => void, id: string): Promise<void> {
    if (handle === null) throw new Error("no store");
    find();
    render(
      <EpicSessionContext.Provider value={handle}>
        <SwitcherArtifactsList
          epicId={EPIC_ID}
          tabId={TAB_ID}
          onClose={() => undefined}
        />
      </EpicSessionContext.Provider>,
      { wrapper: rig.Wrapper },
    );
    const row = await screen.findByTestId(`switcher-artifact-row-${id}`);
    await waitFor(() => expect(isDisabled(row)).toBe(false));
  }

  async function openDelete(id: string): Promise<void> {
    fireEvent.pointerDown(screen.getByTestId(`switcher-more-${id}`), {
      button: 0,
    });
    fireEvent.click(await screen.findByTestId(`switcher-delete-${id}`));
    await screen.findByRole("dialog");
    await waitFor(() => expect(isDisabled(confirmButton())).toBe(false));
  }

  it.each([
    {
      from: "a search hit",
      find: searchFinds,
      title: "Delete selected item?",
    },
    {
      from: "a type-filter result",
      find: typeFilterFinds,
      title: 'Delete "Far ticket"?',
    },
  ])(
    "sends one checked delete for $from on the summary alone, before the row's pin has an answer",
    async ({ find, title }) => {
      await drawResult(find, TARGET);
      act(() => rig.lane.session.hold());

      await openDelete(TARGET);
      expect(rig.lane.session.deliveredOfKind("pins")).toEqual([]);
      within(screen.getByRole("dialog")).getByText(title);
      fireEvent.click(confirmButton());

      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      expect(
        rig.questions
          .requests("deleteSubtree")
          .map((request) => [request.artifactId, request.subtreeToken]),
      ).toEqual([[TARGET, "token-far"]]);
      expect(rig.questions.requests("deleteArtifact")).toEqual([]);
    },
  );

  it("names a search hit in Delete only by its pin's title, and leaves the hit as the search drew it", async () => {
    act(() =>
      rig.lane.upsert([
        entryOf(TARGET, {
          kind: "ticket",
          title: "Renamed far",
          parentId: "p-1",
        }),
      ]),
    );
    await drawResult(searchFinds, TARGET);
    act(() => rig.lane.session.hold());

    await openDelete(TARGET);
    within(screen.getByRole("dialog")).getByText("Delete selected item?");
    act(() => rig.lane.session.resume());

    await within(screen.getByRole("dialog")).findByText(
      'Delete "Renamed far"?',
    );
    expect(isDisabled(confirmButton())).toBe(false);
    within(screen.getByTestId(`switcher-artifact-row-${TARGET}`)).getByText(
      "Far ticket",
    );
  });

  it("keeps a Search Delete title while the pin drops from content to row", async () => {
    await drawResult(searchFinds, TARGET);
    const session =
      getEpicSessionController().readArtifactIndexSession(EPIC_ID);
    if (session === null) throw new Error("expected the index session");
    const releaseContent = session.acquirePin(TARGET, "content");
    await waitFor(() =>
      expect(session.store.getState().pins[TARGET]?.answer).toMatchObject({
        state: "live",
        content: { coverage: "unavailable" },
      }),
    );
    await openDelete(TARGET);
    const dialog = within(screen.getByRole("dialog"));
    dialog.getByText('Delete "Far ticket"?');

    act(() => {
      rig.lane.session.hold();
      releaseContent();
    });
    await waitFor(() =>
      expect(session.store.getState().pins[TARGET]?.answer).toMatchObject({
        state: "live",
        content: null,
      }),
    );

    dialog.getByText('Delete "Far ticket"?');
    expect(isDisabled(confirmButton())).toBe(false);
    const grades = rig.lane.session
      .sentOfKind("pin")
      .flatMap((frame) => frame.pins)
      .filter((pin) => pin.artifactId === TARGET)
      .map((pin) => pin.grade);
    expect(grades).toEqual(["content", "row"]);
  });

  interface HeldTypeAnswer {
    readonly release: (response: EpicIndexSearchTitlesResponse) => void;
  }

  it.each([
    {
      from: "the Type results are",
      supply: (type: HeldTypeAnswer) => type.release(typeAnswer("Renamed far")),
    },
    { from: "the row's pin is", supply: () => rig.lane.session.resume() },
  ])(
    "names no title for a Type result kept from before a hold until $from answered, with Delete enabled before and after",
    async ({ supply }) => {
      await drawResult(typeFilterFinds, TARGET);
      act(() => rig.lane.setIndexConfirmed(false));
      const type = rig.questions.holdNext("searchTitles");
      act(() => {
        rig.lane.upsert([
          entryOf(TARGET, {
            kind: "ticket",
            title: "Renamed far",
            parentId: "p-1",
          }),
        ]);
        rig.lane.setIndexConfirmed(true);
        rig.lane.session.hold();
      });
      await type.requested;

      await openDelete(TARGET);
      within(screen.getByRole("dialog")).getByText("Delete selected item?");
      act(() => supply(type));

      await within(screen.getByRole("dialog")).findByText(
        'Delete "Renamed far"?',
      );
      expect(isDisabled(confirmButton())).toBe(false);
    },
  );

  it("names no title for a browse row whose level has moved until it is read again, and leaves the row as it was drawn", async () => {
    await drawResult(() => undefined, "p-1");
    rig.lane.mode = "queued";
    act(() =>
      rig.lane.upsert([
        entryOf("p-1", { kind: "spec", title: "Renamed parent" }),
      ]),
    );

    await openDelete("p-1");
    within(screen.getByRole("dialog")).getByText("Delete selected item?");
    const row = screen.getByTestId("switcher-artifact-row-p-1");
    within(row).getByText("Parent");
    act(() => rig.lane.flush());

    await within(screen.getByRole("dialog")).findByText(
      'Delete "Renamed parent"?',
    );
  });

  it("names no title for a browse row read before a hold until its pin is answered, though its level still counts it current", async () => {
    await drawResult(() => undefined, "p-1");
    const lane = rig.lane.session;
    const deliver = lane.deliver.bind(lane);
    const pins: Parameters<typeof deliver>[0][] = [];
    vi.spyOn(lane, "deliver").mockImplementation((frame) => {
      if (frame.kind === "pins") pins.push(frame);
      else if (frame.kind !== "levelsChanged") deliver(frame);
    });
    act(() => {
      rig.lane.setIndexConfirmed(false);
      rig.lane.upsert([
        entryOf("p-1", { kind: "spec", title: "Renamed parent" }),
      ]);
      rig.lane.setIndexConfirmed(true);
    });

    await openDelete("p-1");
    within(screen.getByRole("dialog")).getByText("Delete selected item?");
    within(screen.getByTestId("switcher-artifact-row-p-1")).getByText("Parent");
    act(() => {
      for (const frame of pins) deliver(frame);
    });

    await within(screen.getByRole("dialog")).findByText(
      'Delete "Renamed parent"?',
    );
    within(screen.getByTestId("switcher-artifact-row-p-1")).getByText("Parent");
    expect(isDisabled(confirmButton())).toBe(false);
  });

  it("asks for a pending checked delete's receipt again after the row's pin says it is gone, and closes on its answer", async () => {
    const wait = Promise.withResolvers<void>();
    const sleep = vi
      .spyOn(DEFAULT_TRANSPORT_RETRY_POLICY, "sleep")
      .mockReturnValueOnce(wait.promise)
      .mockReturnValue(new Promise(() => undefined));
    const first = rig.questions.holdNext("deleteSubtree");
    await drawResult(searchFinds, TARGET);
    await openDelete(TARGET);
    fireEvent.click(confirmButton());
    await first.requested;
    act(() => first.release({ outcome: "pending" }));
    await waitFor(() => expect(sleep).toHaveBeenCalledTimes(1));

    act(() => rig.lane.remove([markerOf(TARGET)]));
    expect(screen.queryByRole("dialog")).not.toBeNull();
    act(() => wait.resolve());

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    const [sent, ...again] = rig.questions.requests("deleteSubtree");
    expect(again).toEqual([sent]);
    expect(toasts.messages).toEqual([]);
  });

  it("waits for an unchecked delete's reply when the row's pin says it is gone first, and reports nothing unconfirmed", async () => {
    act(() =>
      recordNegotiatedHostMethods(mockLocalHostEntry.hostId, [
        "epic.deleteArtifact",
      ]),
    );
    await drawResult(searchFinds, TARGET);
    await openDelete(TARGET);
    const reply = rig.questions.holdNext("deleteArtifact");
    fireEvent.click(confirmButton());
    await reply.requested;

    act(() => rig.lane.remove([markerOf(TARGET)]));
    expect(screen.queryByRole("dialog")).not.toBeNull();
    act(() => reply.release({ deleted: true }));

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(toasts.messages).toEqual([]);
  });
});

/** The list on the task's own session, whose writes reach the computer. */
function TaskList(): ReactNode {
  const opened = useMaybeOpenEpicHandle();
  useLayoutEffect(() => {
    if (opened !== null) task = opened;
  }, [opened]);
  const index = useArtifactIndexDisplaySession();
  const [indexed, setIndexed] = useState(false);
  if (!indexed && index !== null) setIndexed(true);
  // Once drawn it stays, as the sheet does when its task's index session goes.
  if (opened === null || !indexed) return null;
  return (
    <SwitcherArtifactsList
      epicId={EPIC_ID}
      tabId={TAB_ID}
      onClose={() => undefined}
    />
  );
}

describe("the phone's Rename on an artifact row", () => {
  it("does not rename a replacement from a Type result retained while the fresh page is in flight", async () => {
    holder.search = INACTIVE_SEARCH;
    typeFilterFinds();
    const computer = holdRenames();
    await enabledRow();
    const session = indexSession();
    const result = screen.getByTestId(`switcher-artifact-row-${TARGET}`);
    within(result).getByText("Far ticket");
    const confirmation = session.store.getState().indexConfirmations;
    act(() => {
      session.acquirePin(TARGET, "row");
    });
    await waitFor(() => expect(session.pinAnswerConfirmed(TARGET)).toBe(true));
    const freshPage = rig.questions.holdNext("searchTitles");
    act(() => rig.lane.setIndexConfirmed(false));
    act(() => {
      rig.lane.remove([markerOf(TARGET)]);
      rig.lane.upsert([
        entryOf(TARGET, {
          kind: "ticket",
          title: "Replacement",
          parentId: "p-1",
          createdAt: 2,
        }),
      ]);
      rig.lane.setIndexConfirmed(true);
    });
    await freshPage.requested;
    await waitFor(() => expect(isDisabled(result)).toBe(false));
    expect(indexSession()).toBe(session);
    expect(session.store.getState().indexConfirmations).toBe(confirmation + 1);
    within(result).getByText("Far ticket");
    await waitFor(() => {
      expect(session.pinAnswerConfirmed(TARGET)).toBe(true);
      expect(session.store.getState().pins[TARGET]?.answer).toMatchObject({
        state: "live",
        row: { artifact: { createdAt: 2, title: "Replacement" } },
      });
    });

    fireEvent.pointerDown(screen.getByTestId(`switcher-more-${TARGET}`), {
      button: 0,
    });
    const rename = await screen.findByTestId(`switcher-rename-${TARGET}`);
    expect(isDisabled(rename)).toBe(true);
    expect(screen.queryByTestId(`switcher-rename-input-${TARGET}`)).toBeNull();
    expect(computer.sent).toEqual([]);
  });

  beforeEach(() => {
    // A queued write goes out only under the account that queued it.
    useAuthStore.setState({
      status: "signed-in",
      profile: {
        userId: AUTHENTICATED_USER_FIXTURE_ID,
        userName: AUTHENTICATED_USER_FIXTURE_ID,
        email: AUTHENTICATED_USER_FIXTURE_ID,
      },
      contextMetadata: {
        userId: AUTHENTICATED_USER_FIXTURE_ID,
        username: AUTHENTICATED_USER_FIXTURE_ID,
      },
    });
    searchFinds();
  });

  async function openRename(): Promise<HTMLElement> {
    fireEvent.pointerDown(screen.getByTestId(`switcher-more-${TARGET}`), {
      button: 0,
    });
    fireEvent.click(await screen.findByTestId(`switcher-rename-${TARGET}`));
    return screen.findByTestId(`switcher-rename-input-${TARGET}`);
  }

  function save(): HTMLElement {
    return screen.getByTestId(`switcher-rename-save-${TARGET}`);
  }

  it("opens a Search Rename on its present live pin before the other reader's level changes", async () => {
    const computer = holdRenames();
    await enabledRow();
    const session = indexSession();
    act(() => {
      session
        .holdLevel({
          position: { kind: "artifact", artifactId: "p-1" },
          sort: SORT_BY_NAME,
        })
        .setWindow({ start: 0, end: 10 });
      session.acquirePin(TARGET, "row");
    });
    await waitFor(() => {
      expect(
        confirmedLevelArtifact(session.store.getState(), TARGET)?.createdAt,
      ).toBe(1);
      expect(session.pinAnswerConfirmed(TARGET)).toBe(true);
    });
    const lane = rig.lane.session;
    const deliver = lane.deliver.bind(lane);
    const levels: Parameters<typeof deliver>[0][] = [];
    vi.spyOn(lane, "deliver").mockImplementation((frame) => {
      if (frame.kind === "levelsChanged") levels.push(frame);
      else deliver(frame);
    });
    act(() => {
      rig.lane.remove([markerOf(TARGET)]);
      rig.lane.upsert([
        entryOf(TARGET, {
          kind: "ticket",
          title: "Replacement",
          parentId: "p-1",
          createdAt: 2,
        }),
      ]);
    });
    await waitFor(() => {
      expect(session.pinAnswerConfirmed(TARGET)).toBe(true);
      expect(session.store.getState().pins[TARGET]?.answer).toMatchObject({
        state: "live",
        row: { artifact: { createdAt: 2, title: "Replacement" } },
      });
    });
    expect(levels.length).toBeGreaterThan(0);
    expect(
      confirmedLevelArtifact(session.store.getState(), TARGET)?.createdAt,
    ).toBe(1);
    fireEvent.pointerDown(screen.getByTestId(`switcher-more-${TARGET}`), {
      button: 0,
    });
    const rename = await screen.findByTestId(`switcher-rename-${TARGET}`);
    expect(isDisabled(rename)).toBe(false);
    fireEvent.click(rename);
    const input = screen.getByTestId(`switcher-rename-input-${TARGET}`);
    fireEvent.change(input, { target: { value: "Search draft" } });
    await waitFor(() => expect(isDisabled(save())).toBe(false));
    fireEvent.click(save());
    await waitFor(() =>
      expect(computer.sent).toEqual([
        { epicId: EPIC_ID, artifactId: TARGET, title: "Search draft" },
      ]),
    );
  });

  async function enabledRow(): Promise<void> {
    render(<TaskList />, { wrapper: rig.Wrapper });
    const row = await screen.findByTestId(`switcher-artifact-row-${TARGET}`);
    await waitFor(() => expect(isDisabled(row)).toBe(false));
  }

  /** What left the app: the fake computer serves no rename, so it only hears it. */
  function renamesSent(calls: readonly (readonly unknown[])[]): unknown[] {
    return calls
      .filter(([method]) => method === "epic.renameArtifact")
      .map(([, params]) => params);
  }

  const RENAMED = [
    { epicId: EPIC_ID, artifactId: TARGET, title: "Local draft" },
  ];

  it.each([
    { source: "a search hit", find: searchFinds },
    { source: "a Type result", find: typeFilterFinds },
  ])(
    "keeps a draft from $source through a hold and saves once the index stands again",
    async ({ find }) => {
      holder.search = INACTIVE_SEARCH;
      find();
      const wire = vi.spyOn(MockHostMessenger.prototype, "request");
      await enabledRow();
      const input = await openRename();
      fireEvent.change(input, { target: { value: "Local draft" } });
      await waitFor(() => expect(isDisabled(save())).toBe(false));

      act(() => rig.lane.setIndexConfirmed(false));
      expect(screen.getByTestId(`switcher-rename-input-${TARGET}`)).toBe(input);
      expect(input).toHaveProperty("value", "Local draft");
      expect(isDisabled(save())).toBe(true);
      fireEvent.click(save());

      expect(renamesSent(wire.mock.calls)).toEqual([]);

      // The index stands again while the row's pin is still unanswered.
      act(() => {
        rig.lane.setIndexConfirmed(true);
        rig.lane.session.hold();
      });
      await waitFor(() => expect(isDisabled(save())).toBe(false));
      expect(
        getEpicSessionController()
          .readArtifactIndexSession(EPIC_ID)
          ?.pinAnswerConfirmed(TARGET),
      ).toBe(false);
      fireEvent.click(save());

      await waitFor(() =>
        expect(renamesSent(wire.mock.calls)).toEqual(RENAMED),
      );
    },
  );

  it("does not send a confirmed Type result's queued rename to a replacement that answers its first pin", async () => {
    holder.search = INACTIVE_SEARCH;
    typeFilterFinds();
    const computer = holdRenames();
    await enabledRow();
    const session = indexSession();
    expect(listedArtifactsOf(session.store.getState(), TARGET)).toEqual([]);

    const other = { epicId: EPIC_ID, artifactId: "p-1", title: "Other" };
    act(() => {
      void task?.store.getState().enqueueWriteCommand({
        kind: "rename-artifact",
        artifactId: "p-1",
        title: "Other",
      });
    });
    await waitFor(() => expect(computer.sent).toEqual([other]));

    rig.lane.mode = "queued";
    const input = await openRename();
    expect(input).toHaveProperty("value", "Far ticket");
    fireEvent.change(input, { target: { value: "Local draft" } });
    expect(session.pinAnswerConfirmed(TARGET)).toBe(false);
    await waitFor(() => expect(isDisabled(save())).toBe(false));
    fireEvent.click(save());
    await waitFor(() =>
      expect(
        task?.store.getState().writeCommands.map((command) => command.state),
      ).toEqual(["pending", "pending"]),
    );

    act(() => {
      rig.lane.remove([markerOf(TARGET)]);
      rig.lane.upsert([
        entryOf(TARGET, {
          kind: "ticket",
          title: "Far ticket",
          parentId: "p-1",
          createdAt: 2,
        }),
      ]);
      rig.lane.mode = "sync";
      rig.lane.flush();
    });
    await waitFor(() => expect(session.pinAnswerConfirmed(TARGET)).toBe(true));
    expect(session.store.getState().pins[TARGET]?.answer).toMatchObject({
      state: "live",
      row: { artifact: { createdAt: 2 } },
    });
    expect(computer.sent).toEqual([other]);

    act(() => computer.reply("updated"));
    await waitFor(() => {
      const tail = task?.store.getState().writeCommands.at(-1);
      expect(tail?.intent).toMatchObject({ artifactId: TARGET });
      expect(tail?.state !== "pending" || computer.sent.length > 1).toBe(true);
    });
    expect(computer.sent).toEqual([other]);
  });

  it("takes a draft and saves it once while the row's pin is unanswered", async () => {
    const wire = vi.spyOn(MockHostMessenger.prototype, "request");
    await enabledRow();
    act(() => rig.lane.session.hold());
    const input = await openRename();

    expect(input.hasAttribute("readonly")).toBe(false);
    expect(isDisabled(input)).toBe(false);
    fireEvent.change(input, { target: { value: "Local draft" } });
    expect(rig.lane.session.deliveredOfKind("pins")).toEqual([]);
    await waitFor(() => expect(isDisabled(save())).toBe(false));
    fireEvent.click(save());

    await waitFor(() => expect(renamesSent(wire.mock.calls)).toEqual(RENAMED));
    expect(rig.lane.session.deliveredOfKind("pins")).toEqual([]);
    act(() => rig.lane.session.resume());
    await act(() => Promise.resolve());
    expect(renamesSent(wire.mock.calls)).toEqual(RENAMED);
  });
  const SENT = RENAMED[0];

  /** The task's index, whose pin and levels the case below reads. */
  function indexSession() {
    const session =
      getEpicSessionController().readArtifactIndexSession(EPIC_ID);
    if (session === null) throw new Error("expected the index session");
    return session;
  }

  /** Answers the level requests waiting on the lane, and nothing else. */
  function answerWatches(): void {
    const { session } = rig.lane;
    act(() => {
      for (const frame of session.queued.splice(0)) {
        if (frame.kind === "watch") rig.lane.answer(session, frame);
        else session.queued.push(frame);
      }
    });
  }

  function createdAtOfParent(session: ArtifactIndexSession): {
    pin: number | null;
    listed: number[];
  } {
    const state = session.store.getState();
    const answer = state.pins["p-1"]?.answer;
    return {
      pin: answer?.state === "live" ? answer.row.artifact.createdAt : null,
      listed: listedArtifactsOf(state, "p-1").map((row) => row.createdAt),
    };
  }

  it("saves a browse row's rename once when its listed creation, over a pin showing the earlier one, is confirmed before the request leaves", async () => {
    holder.search = INACTIVE_SEARCH;
    const computer = holdRenames();
    render(<TaskList />, { wrapper: rig.Wrapper });
    await screen.findByTestId("switcher-artifact-row-p-1");
    // Held here: a task that is not standing hands out no active session.
    const session = indexSession();
    act(() => {
      session.acquirePin("p-1", "row");
    });
    await waitFor(() => expect(session.pinAnswerConfirmed("p-1")).toBe(true));
    const earlier = rig.lane.session.deliveredFrames.findLast(
      (frame) => frame.kind === "pins",
    );
    if (earlier === undefined) throw new Error("the row has no pin answer");

    act(() => rig.lane.setIndexConfirmed(false));
    act(() => {
      rig.lane.remove([markerOf("p-1")]);
      rig.lane.upsert([
        entryOf("p-1", { kind: "spec", title: "Parent", createdAt: 2 }),
      ]);
    });
    await waitFor(() => expect(createdAtOfParent(session).pin).toBe(2));
    act(() => rig.lane.session.deliver(earlier));
    rig.lane.mode = "queued";
    act(() => rig.lane.setIndexConfirmed(true));
    await waitFor(() =>
      expect(rig.lane.session.queued.map((frame) => frame.kind)).toEqual(
        expect.arrayContaining(["watch", "pin"]),
      ),
    );
    answerWatches();
    await waitFor(() =>
      expect(createdAtOfParent(session)).toEqual({ pin: 1, listed: [2] }),
    );
    expect(session.pinAnswerConfirmed("p-1")).toBe(false);

    fireEvent.pointerDown(await screen.findByTestId("switcher-more-p-1"), {
      button: 0,
    });
    fireEvent.click(await screen.findByTestId("switcher-rename-p-1"));
    const input = await screen.findByTestId("switcher-rename-input-p-1");
    fireEvent.change(input, { target: { value: "Local draft" } });
    const confirm = screen.getByTestId("switcher-rename-save-p-1");
    await waitFor(() => expect(isDisabled(confirm)).toBe(false));
    // Writes go out one at a time: an earlier one holds this one's request.
    const other = { epicId: EPIC_ID, artifactId: TARGET, title: "Other" };
    act(() => {
      void task?.store.getState().enqueueWriteCommand({
        kind: "rename-artifact",
        artifactId: TARGET,
        title: "Other",
      });
    });
    await waitFor(() => expect(computer.sent).toEqual([other]));
    fireEvent.click(confirm);
    expect(
      task?.store.getState().writeCommands.map((command) => command.state),
    ).toEqual(["pending", "pending"]);
    expect(session.pinAnswerConfirmed("p-1")).toBe(false);

    rig.lane.mode = "sync";
    act(() => rig.lane.flush());
    await waitFor(() => expect(session.pinAnswerConfirmed("p-1")).toBe(true));
    expect(createdAtOfParent(session)).toEqual({ pin: 2, listed: [2] });
    expect(computer.sent).toEqual([other]);
    act(() => computer.reply("updated"));

    const sent = { epicId: EPIC_ID, artifactId: "p-1", title: "Local draft" };
    await waitFor(() => expect(computer.sent).toEqual([other, sent]));
    act(() => computer.reply("updated"));
    await waitFor(() =>
      expect(screen.queryByTestId("switcher-rename-dialog")).toBeNull(),
    );
    expect(computer.sent).toEqual([other, sent]);
    expect(toasts.messages).toEqual([]);
  });

  it("closes a browse row's dialog as soon as a current row is another creation, with the pin still silent, and sends nothing", async () => {
    holder.search = INACTIVE_SEARCH;
    const computer = holdRenames();
    render(<TaskList />, { wrapper: rig.Wrapper });
    await screen.findByTestId("switcher-artifact-row-p-1");
    const session = indexSession();
    act(() => {
      session.acquirePin("p-1", "row");
    });
    await waitFor(() => expect(session.pinAnswerConfirmed("p-1")).toBe(true));
    fireEvent.pointerDown(screen.getByTestId("switcher-more-p-1"), {
      button: 0,
    });
    fireEvent.click(await screen.findByTestId("switcher-rename-p-1"));
    const input = await screen.findByTestId("switcher-rename-input-p-1");
    fireEvent.change(input, { target: { value: "Local draft" } });
    expect(createdAtOfParent(session)).toEqual({ pin: 1, listed: [1] });

    // The row changes while the subscription is down, and the next one has
    // its levels answered and not its pin.
    act(() => rig.lane.session.drop());
    act(() => {
      rig.lane.remove([markerOf("p-1")]);
      rig.lane.upsert([
        entryOf("p-1", { kind: "spec", title: "Parent", createdAt: 2 }),
      ]);
    });
    rig.lane.mode = "queued";
    act(() => rig.lane.session.connect());
    await waitFor(() =>
      expect(rig.lane.session.queued.map((frame) => frame.kind)).toContain(
        "watch",
      ),
    );
    expect(screen.getByTestId("switcher-rename-input-p-1")).toBe(input);
    answerWatches();

    await waitFor(() =>
      expect(screen.queryByTestId("switcher-rename-dialog")).toBeNull(),
    );
    expect(createdAtOfParent(session).listed).toEqual([2]);
    expect(session.pinAnswerConfirmed("p-1")).toBe(false);
    expect(task?.store.getState().writeCommands).toEqual([]);
    expect(computer.sent).toEqual([]);

    rig.lane.mode = "sync";
    act(() => rig.lane.flush());
    await waitFor(() => expect(session.pinAnswerConfirmed("p-1")).toBe(true));
    expect(screen.queryByTestId("switcher-rename-dialog")).toBeNull();
    expect(computer.sent).toEqual([]);
  });

  async function sendDraft(computer: RenameComputer): Promise<void> {
    await enabledRow();
    const input = await openRename();
    fireEvent.change(input, { target: { value: "Local draft" } });
    await waitFor(() => expect(isDisabled(save())).toBe(false));
    fireEvent.click(save());
    await waitFor(() => expect(computer.sent).toEqual([SENT]));
    await waitFor(() =>
      expect(screen.queryByTestId("switcher-rename-dialog")).toBeNull(),
    );
  }

  async function replaceEpoch(): Promise<void> {
    act(() => rig.lane.changeAuthorityEpoch("creation-c91e"));
    act(() => rig.serveCurrentEpoch());
    await waitFor(() =>
      expect(
        getEpicSessionController()
          .readArtifactIndexSession(EPIC_ID)
          ?.store.getState().authorityEpoch,
      ).toBe("creation-c91e"),
    );
  }

  it("closes the dialog and sends nothing when the same row returns under a new authority epoch", async () => {
    const wire = vi.spyOn(MockHostMessenger.prototype, "request");
    await enabledRow();
    const input = await openRename();
    fireEvent.change(input, { target: { value: "Local draft" } });
    await waitFor(() => expect(isDisabled(save())).toBe(false));

    await replaceEpoch();

    await waitFor(() =>
      expect(screen.queryByTestId("switcher-rename-dialog")).toBeNull(),
    );
    expect(renamesSent(wire.mock.calls)).toEqual([]);
  });

  it("opens nothing when the same row returns under a new authority epoch before the refusal", async () => {
    const computer = holdRenames();
    await sendDraft(computer);
    await replaceEpoch();

    act(() => computer.reply("refused"));

    await waitFor(() =>
      expect(toasts.messages).toEqual(["Couldn't rename artifact."]),
    );
    await act(() => Promise.resolve());
    expect(screen.queryByTestId("switcher-rename-dialog")).toBeNull();
    expect(computer.sent).toEqual([SENT]);
  });

  it("disables Rename while the index answers the row as gone, and enables it once that answer is from before a hold", async () => {
    await enabledRow();
    act(() => rig.lane.remove([markerOf(TARGET)]));
    fireEvent.pointerDown(screen.getByTestId(`switcher-more-${TARGET}`), {
      button: 0,
    });
    const rename = await screen.findByTestId(`switcher-rename-${TARGET}`);
    await waitFor(() => expect(isDisabled(rename)).toBe(true));

    act(() => rig.lane.setIndexConfirmed(false));
    act(() => {
      rig.lane.setIndexConfirmed(true);
      rig.lane.session.hold();
    });

    await waitFor(() =>
      expect(isDisabled(screen.getByTestId(`switcher-rename-${TARGET}`))).toBe(
        false,
      ),
    );
  });

  it("opens again on the draft when the rename is refused, and Save sends it again", async () => {
    const computer = holdRenames();
    await sendDraft(computer);

    act(() => computer.reply("refused"));

    const input = await screen.findByTestId(`switcher-rename-input-${TARGET}`);
    expect(input).toHaveProperty("value", "Local draft");
    expect(toasts.messages).toEqual(["Couldn't rename artifact."]);
    await waitFor(() => expect(isDisabled(save())).toBe(false));

    fireEvent.click(save());

    await waitFor(() => expect(computer.sent).toEqual([SENT, SENT]));
  });

  it.each([
    { ended: "gone", replacement: null },
    { ended: "another creation", replacement: 2 },
  ])(
    "stays closed when the row is $ended by the time it is refused",
    async ({ replacement }) => {
      const computer = holdRenames();
      await sendDraft(computer);
      act(() => {
        rig.lane.remove([markerOf(TARGET)]);
        if (replacement === null) return;
        rig.lane.upsert([
          entryOf(TARGET, {
            kind: "ticket",
            title: "Far ticket",
            parentId: "p-1",
            createdAt: replacement,
          }),
        ]);
      });

      act(() => computer.reply("refused"));

      await waitFor(() =>
        expect(toasts.messages).toEqual(["Couldn't rename artifact."]),
      );
      await act(() => Promise.resolve());
      expect(screen.queryByTestId("switcher-rename-dialog")).toBeNull();
    },
  );

  it("stays closed when the write expires without an answer", async () => {
    const computer = holdRenames();
    await sendDraft(computer);
    vi.useFakeTimers({ shouldAdvanceTime: true });

    act(() => computer.reply("outcomeUnknown"));
    // Past the time a write with no answer is kept.
    await act(() => vi.advanceTimersByTimeAsync(30_000));

    expect(screen.queryByTestId("switcher-rename-dialog")).toBeNull();
    expect(toasts.messages).not.toContain("Couldn't rename artifact.");
  });
});
