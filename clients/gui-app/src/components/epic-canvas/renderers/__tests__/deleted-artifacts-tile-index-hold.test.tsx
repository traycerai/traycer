/**
 * The Deleted tile of a paged task while its index is held: the computer
 * withdraws `standing` in the same authority epoch, so the active index
 * session goes and the displayed one stays.
 */
import { HostRequestAbortedError } from "@traycer-clients/shared/host-transport/host-messenger";
import { useState, type ReactNode } from "react";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  recordNegotiatedHostManifest,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { hostDispatchIsCurrent } from "@traycer/protocol/host-transport/dispatch-lifetime";
import { TabBodySelectedContext } from "@/components/epic-canvas/canvas/tab-body-selected-context";
import { DeletedArtifactsTile } from "@/components/epic-canvas/renderers/deleted-artifacts-tile";
import { PaneVisibilityContext } from "@/components/epic-tabs/pane-visibility-context";
import {
  createAttestedIndexLaneRig,
  disposeIndexLaneRig,
  type IndexLaneRig,
} from "@/lib/host/test-support/index-lane-session-rig";
import {
  __getOpenEpicRegistryForTests,
  EpicSessionContext,
} from "@/lib/registries/epic-session-registry";
import { useMaybeOpenEpicHandle } from "@/providers/use-open-epic-handle";
import {
  ArtifactIndexSessionContext,
  useArtifactIndexDisplaySession,
  useArtifactIndexSession,
} from "@/stores/epics/artifact-index/artifact-index-session-context";
import { createArtifactPageReaders } from "@/stores/epics/artifact-index/artifact-page-readers";
import { createArtifactPageSession } from "@/stores/epics/artifact-index/artifact-page-session";
import { silentLaneFactories } from "@/stores/epics/open-epic/test-support/lane-session-fixture";
import { openStoreForTest } from "@/stores/epics/open-epic/test-support/open-store-for-test";
import { makeDeletedArtifactsTileRef } from "@/stores/epics/canvas/tile-schema/deleted-artifacts-tile";

const EPIC_ID = "epic-deleted-hold";
const TAB_ID = "tab-deleted-hold";
const HOST_ID = "host-a";

interface Entry {
  readonly artifactId: string;
  readonly deleteId: string;
  readonly deletedAt: number;
  readonly title: string;
  readonly kind: "spec";
}

/** The computer the tile asks: its Deleted pages, and what it was asked. */
const host = vi.hoisted(() => ({
  pages: new Map<
    string | null,
    { entries: unknown[]; nextCursor: string | null }
  >(),
  listCursors: [] as Array<string | null>,
  onList: null as ((cursor: string | null) => void) | null,
  onRevive: null as (() => void) | null,
  /** While set, a first-page read is not answered until it settles. */
  holdFirstPage: null as Promise<void> | null,
  /** While set, a restore waits in the requester's queue until it settles. */
  restoreQueue: null as Promise<void> | null,
  /** While set, the next read of `method` waits in the requester's queue. */
  readQueue: null as {
    readonly method: string;
    readonly release: Promise<void>;
    readonly onQueued: () => void;
  } | null,
  /** What each restore that left the requester named. */
  sentRestores: [] as unknown[],
  previewReads: 0,
  failPreview: false,
  /** Mounts the tile as soon as the task opens, confirmed index or not. */
  mountOnOpen: false,
}));

const hostClient = vi.hoisted(() => {
  interface Params {
    readonly cursor?: string | null;
    readonly artifactId?: string;
    readonly deleteId?: string | null;
  }
  const send = (
    method: string,
    params: Params,
    dispatchSignal: AbortSignal | null,
  ): Promise<unknown> => {
    // A read, like a restore, is refused as it leaves if its check fails.
    if (
      method !== "epic.deletedArtifacts.revive" &&
      !hostDispatchIsCurrent(dispatchSignal)
    )
      return Promise.reject(
        new HostRequestAbortedError({
          method,
          message: "Withdrawn before dispatch",
          requestId: "unsent-read",
          mayHaveDispatched: false,
        }),
      );
    if (method === "epic.deletedArtifacts.list") {
      const cursor = params.cursor ?? null;
      host.listCursors.push(cursor);
      host.onList?.(cursor);
      const answered =
        cursor === null ? (host.holdFirstPage ?? Promise.resolve()) : null;
      return (answered ?? Promise.resolve()).then(() => ({
        source: "records",
        ...host.pages.get(cursor),
      }));
    }
    if (method === "epic.deletedArtifacts.revive") {
      host.onRevive?.();
      // As the transport does, the caller's dispatch check is read when the
      // request leaves the queue. A restore that leaves stays unanswered, so
      // its button stays pending.
      const leave = (): Promise<unknown> => {
        if (!hostDispatchIsCurrent(dispatchSignal))
          return Promise.reject(new Error("withdrawn before dispatch"));
        host.sentRestores.push({
          artifactId: params.artifactId,
          deleteId: params.deleteId,
        });
        return new Promise(() => undefined);
      };
      return host.restoreQueue === null
        ? leave()
        : host.restoreQueue.then(leave);
    }
    if (method === "epic.deletedArtifacts.read") {
      host.previewReads += 1;
      if (host.failPreview)
        return Promise.reject(new Error("preview read failed"));
    }
    return Promise.resolve({
      source: "records",
      kind: "unavailable",
      reason: "notStored",
    });
  };
  return {
    getActiveHostId: () => "host-a",
    getRequestContextUserId: () => "user-a",
    request: (method: string, params: Params) => send(method, params, null),
    requestWithSignal: (method: string, params: Params) =>
      send(method, params, null),
    requestWithOptions: (
      method: string,
      params: Params,
      options: { readonly dispatchSignal?: AbortSignal },
    ) => {
      const leave = (): Promise<unknown> =>
        send(method, params, options.dispatchSignal ?? null);
      const queue = host.readQueue;
      if (queue?.method !== method) return leave();
      host.readQueue = null;
      queue.onQueued();
      return queue.release.then(leave);
    },
  };
});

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
vi.mock("@/hooks/host/use-tab-host-client", () => ({
  useTabHostClient: () => hostClient,
}));
vi.mock("@/components/epic-canvas/hooks/use-tab-host-id", () => ({
  useTabHostId: () => "host-a",
}));
vi.mock("@/hooks/epic/use-deleted-artifacts-available", () => ({
  useDeletedArtifactsAvailable: () => true,
}));

const entry = (title: string, minutesAgo: number): Entry => ({
  artifactId: `artifact-${title}`,
  deleteId: `delete-${title}`,
  deletedAt: 1_700_000_000_000 - minutesAgo * 60_000,
  title,
  kind: "spec",
});

const NEWEST = entry("Newest", 1);
/** What a restore of `NEWEST` names on the wire. */
const RESTORE_NEWEST = {
  artifactId: NEWEST.artifactId,
  deleteId: NEWEST.deleteId,
};
const OLDER = entry("Older", 2);
const FRESH = entry("Fresh", 3);

let rig: IndexLaneRig;

/**
 * Mounts the tile only once the index session is published, so no read is
 * made off the lane before the case starts.
 */
function Tile({ visible }: { readonly visible: boolean }): ReactNode {
  const task = useMaybeOpenEpicHandle();
  const active = useArtifactIndexSession();
  const displayed = useArtifactIndexDisplaySession();
  let index = "none";
  if (active !== null) index = "active";
  else if (displayed !== null) index = "held";
  const [mounted, setMounted] = useState(false);
  if (!mounted && active !== null) setMounted(true);
  return (
    <>
      <output data-testid="index-state">{index}</output>
      {mounted || (host.mountOnOpen && task !== null) ? (
        <PaneVisibilityContext value>
          <TabBodySelectedContext value={visible}>
            <DeletedArtifactsTile
              node={makeDeletedArtifactsTileRef(EPIC_ID, HOST_ID)}
            />
          </TabBodySelectedContext>
        </PaneVisibilityContext>
      ) : null}
    </>
  );
}

const indexState = (): string => screen.getByTestId("index-state").textContent;

const previewName = /^Preview deleted artifact /;
const listedTitles = (): string[] =>
  screen
    .getAllByRole("button", { name: previewName })
    .map((button) =>
      (button.getAttribute("aria-label") ?? "").replace(previewName, ""),
    );
const preview = (title: string): HTMLElement =>
  screen.getByRole("button", { name: `Preview deleted artifact ${title}` });
const findPreview = (title: string): Promise<HTMLElement> =>
  screen.findByRole("button", { name: `Preview deleted artifact ${title}` });

function restoreButton(title: string): HTMLButtonElement {
  const row = preview(title).parentElement;
  if (row === null) throw new Error(`no row for ${title}`);
  return within(row).getByRole<HTMLButtonElement>("button", {
    name: /Restore artifact/,
  });
}

const loadMoreButton = (): HTMLButtonElement =>
  screen.getByRole<HTMLButtonElement>("button", { name: "Load more" });

/** The preview pane still names `title`. */
function expectPreviewOf(title: string): void {
  const pane = screen.getByRole("region", { name: "Deleted artifact preview" });
  expect(within(pane).getByText(title)).toBeTruthy();
}

/** Ask before the act that causes it. */
function nextList(): Promise<string | null> {
  return new Promise((resolve) => {
    host.onList = (cursor) => {
      host.onList = null;
      resolve(cursor);
    };
  });
}

/** Holds the next read of `method` in the queue, before it leaves. */
function queueRead(method: string): {
  readonly queued: Promise<void>;
  readonly release: () => void;
} {
  const queued = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  host.readQueue = {
    method,
    release: release.promise,
    onQueued: queued.resolve,
  };
  return { queued: queued.promise, release: () => release.resolve() };
}

const restoreButtons = (): HTMLButtonElement[] =>
  screen.queryAllByRole<HTMLButtonElement>("button", {
    name: /Restore artifact/,
  });

async function runPastListRetry(trigger: () => void): Promise<void> {
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
  try {
    trigger();
    // The app query client allows one retry. TanStack's first retry delay
    // is 1,000 ms, so advance beyond it while the cached list is still fresh.
    await act(() => vi.advanceTimersByTimeAsync(1_001));
  } finally {
    vi.useRealTimers();
  }
}

/** Lets whatever the last step queued run. */
async function settle(): Promise<void> {
  await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
}

/** Cached Deleted lists that name no generation of deletions yet hold data. */
function unscopedListData(): unknown[] {
  return rig.queryClient
    .getQueryCache()
    .getAll()
    .filter(
      (query) =>
        query.queryKey.includes("epic.deletedArtifacts.list") &&
        typeof query.queryKey.at(-1) !== "string",
    )
    .flatMap((query) =>
      query.state.data === undefined ? [] : [query.queryKey],
    );
}

/** One page on screen under the confirmed index. */
async function openOnePage(): Promise<void> {
  host.pages.set(null, { entries: [NEWEST], nextCursor: null });
  render(
    <rig.Wrapper>
      <Tile visible />
    </rig.Wrapper>,
  );
  await findPreview("Newest");
  expect(indexState()).toBe("active");
}

function loseAccess(): void {
  const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
  if (handle === null) throw new Error("the task is not open");
  act(() => handle.store.setState({ accessLost: true }));
}

/**
 * Both pages on screen, the second page's entry selected and its restore
 * out, with the computer's later reads counted from here.
 */
async function openTwoPages(): Promise<void> {
  host.pages.set(null, { entries: [NEWEST], nextCursor: "after-newest" });
  host.pages.set("after-newest", {
    entries: [OLDER],
    nextCursor: "after-older",
  });
  render(
    <rig.Wrapper>
      <Tile visible />
    </rig.Wrapper>,
  );
  await findPreview("Newest");
  fireEvent.click(await screen.findByRole("button", { name: "Load more" }));
  await findPreview("Older");
  fireEvent.click(preview("Older"));
  const revived = new Promise<void>((resolve) => {
    host.onRevive = resolve;
  });
  await act(async () => {
    fireEvent.click(restoreButton("Older"));
    await revived;
  });
  await waitFor(() => expect(restoreButton("Older").disabled).toBe(true));
  expect(indexState()).toBe("active");
  expect(preview("Older").getAttribute("aria-pressed")).toBe("true");
  expect(restoreButton("Newest").disabled).toBe(false);
  expect(loadMoreButton().disabled).toBe(false);
  expect(host.listCursors).toEqual([null, "after-newest"]);
  host.listCursors = [];
}

beforeEach(() => {
  host.pages = new Map();
  host.listCursors = [];
  host.onList = null;
  host.onRevive = null;
  host.holdFirstPage = null;
  host.restoreQueue = null;
  host.readQueue = null;
  host.sentRestores = [];
  host.previewReads = 0;
  host.failPreview = false;
  host.mountOnOpen = false;
  resetNegotiatedManifests();
  recordNegotiatedHostManifest(HOST_ID, {
    "epic.deletedArtifacts.list": { major: 2, minor: 0 },
    "epic.deletedArtifacts.read": { major: 1, minor: 0 },
    "epic.deletedArtifacts.revive": { major: 2, minor: 0 },
  });
  rig = createAttestedIndexLaneRig({ epicId: EPIC_ID, tabId: TAB_ID });
});

afterEach(() => {
  cleanup();
  disposeIndexLaneRig();
  rig.queryClient.clear();
  resetNegotiatedManifests();
});

function openPagedDeletedTile() {
  const authorityEpoch = "read-epoch";
  const handle = openStoreForTest({
    epicId: EPIC_ID,
    userId: "user-a",
    factories: silentLaneFactories(),
    writeCommand: null,
  });
  const mode = {
    pair: "state2Read1" as const,
    authorityEpoch,
    replicaGeneration: 1,
    cycle: 1,
  };
  handle.store.setState({
    snapshotLoaded: true,
    permissionRole: "editor",
    artifactRecordMode: mode,
    artifactRecordDisplayMode: mode,
  });
  const pages = createArtifactPageSession(EPIC_ID, undefined);
  const readers = createArtifactPageReaders(EPIC_ID, pages);
  const attachment = pages.attach({
    authorityEpoch,
    current: () => true,
    read: () =>
      Promise.reject(new Error("The Deleted tab reads no index rows")),
  });
  const draw = (visible: boolean) => (
    <QueryClientProvider client={rig.queryClient}>
      <EpicSessionContext.Provider value={handle}>
        <ArtifactIndexSessionContext.Provider value={readers}>
          <Tile visible={visible} />
        </ArtifactIndexSessionContext.Provider>
      </EpicSessionContext.Provider>
    </QueryClientProvider>
  );
  const view = render(draw(true));
  return {
    show: (visible: boolean) => view.rerender(draw(visible)),
    noticeRestore: () =>
      attachment.notice({
        authorityEpoch,
        kind: "artifactsChanged",
        hasBinaryPayload: false,
        revision: { published: 2, edits: 0 },
        deletedIds: [],
        deletionsOverflowed: false,
      }),
    noticeRestored: (includeRestored: boolean) =>
      attachment.notice({
        authorityEpoch,
        kind: "artifactsChanged",
        hasBinaryPayload: false,
        revision: { published: 2, edits: 0 },
        deletedIds: [],
        ...(includeRestored
          ? { restoredIds: [NEWEST.artifactId, FRESH.artifactId] }
          : {}),
        deletionsOverflowed: false,
      }),
    dispose() {
      view.unmount();
      readers.dispose();
      attachment.close();
      handle.dispose();
    },
  };
}

describe("showing the Deleted tab on a paged task", () => {
  it.each([2, 1])(
    "refreshes Deleted for a restored parent and child on 2.%s",
    async (minor) => {
      // Parent P and independently deleted child R are listed; restoring R
      // also restores P, while sibling S remains deleted and becomes its own list row.
      host.pages.set(null, { entries: [NEWEST], nextCursor: "next" });
      host.pages.set("next", { entries: [FRESH], nextCursor: null });
      const tile = openPagedDeletedTile();
      try {
        await findPreview("Newest");
        fireEvent.click(loadMoreButton());
        await findPreview("Fresh");
        expect(host.listCursors).toEqual([null, "next"]);
        host.pages.set(null, { entries: [OLDER], nextCursor: null });
        await runPastListRetry(() =>
          act(() => tile.noticeRestored(minor === 2)),
        );
        if (minor === 2) {
          await waitFor(() =>
            expect(host.listCursors).toEqual([null, "next", null]),
          );
          expect(listedTitles()).toEqual(["Older"]);
        } else {
          expect(listedTitles()).toEqual(["Newest", "Fresh"]);
          expect(host.listCursors).toEqual([null, "next"]);
        }
      } finally {
        tile.dispose();
      }
    },
  );

  it("refreshes each loaded page once when shown again within the freshness window", async () => {
    host.pages.set(null, { entries: [NEWEST, FRESH], nextCursor: "next" });
    host.pages.set("next", { entries: [OLDER], nextCursor: null });
    const tile = openPagedDeletedTile();
    try {
      await findPreview("Newest");
      fireEvent.click(loadMoreButton());
      await findPreview("Older");
      expect(host.listCursors).toEqual([null, "next"]);

      host.pages.set(null, { entries: [FRESH], nextCursor: "next" });
      await runPastListRetry(() => act(() => tile.noticeRestore()));
      expect(listedTitles()).toEqual(["Newest", "Fresh", "Older"]);
      expect(restoreButton("Newest").disabled).toBe(false);
      expect(host.listCursors).toEqual([null, "next"]);

      tile.show(false);
      tile.show(true);
      await waitFor(() => expect(listedTitles()).toEqual(["Fresh", "Older"]));
      expect(host.listCursors).toEqual([null, "next", null, "next"]);
    } finally {
      tile.dispose();
    }
  });

  it("refreshes when shown again after being hidden during a read", async () => {
    host.pages.set(null, { entries: [NEWEST], nextCursor: null });
    const tile = openPagedDeletedTile();
    const pending = Promise.withResolvers<void>();
    try {
      await findPreview("Newest");
      tile.show(false);

      host.holdFirstPage = pending.promise;
      tile.show(true);
      await waitFor(() => expect(host.listCursors).toEqual([null, null]));
      tile.show(false);

      host.holdFirstPage = null;
      host.pages.set(null, { entries: [FRESH], nextCursor: null });
      tile.show(true);
      await findPreview("Fresh");
      expect(host.listCursors).toEqual([null, null, null]);
    } finally {
      pending.resolve();
      tile.dispose();
    }
  });
});

it("keeps the older index lane's fresh list when shown again", async () => {
  host.pages.set(null, { entries: [NEWEST], nextCursor: null });
  const draw = (visible: boolean) => (
    <rig.Wrapper>
      <Tile visible={visible} />
    </rig.Wrapper>
  );
  const view = render(draw(true));
  await findPreview("Newest");

  await runPastListRetry(() => {
    view.rerender(draw(false));
    view.rerender(draw(true));
  });
  expect(listedTitles()).toEqual(["Newest"]);
  expect(host.listCursors).toEqual([null]);
});

describe("the Deleted tile while a paged task's index is held", () => {
  it("keeps its pages, preview and pending restore with its controls inactive, and refreshes on the next deletions cue", async () => {
    await openTwoPages();

    await act(async () => {
      rig.lane.setIndexConfirmed(false);
      await Promise.resolve();
    });

    expect(indexState()).toBe("held");
    expect(listedTitles()).toEqual(["Newest", "Older"]);
    expect(preview("Older").getAttribute("aria-pressed")).toBe("true");
    expectPreviewOf("Older");
    expect(restoreButton("Older").disabled).toBe(true);
    expect(restoreButton("Newest").disabled).toBe(true);
    expect(loadMoreButton().disabled).toBe(true);
    await act(async () => {
      fireEvent.click(preview("Newest"));
      fireEvent.click(loadMoreButton());
      await Promise.resolve();
    });
    expect(preview("Older").getAttribute("aria-pressed")).toBe("true");
    expectPreviewOf("Older");
    expect(host.listCursors).toEqual([]);

    await act(async () => {
      rig.lane.setIndexConfirmed(true);
      await Promise.resolve();
    });

    // Nothing was deleted or restored, so the pages are still current.
    expect(indexState()).toBe("active");
    expect(listedTitles()).toEqual(["Newest", "Older"]);
    expect(preview("Older").getAttribute("aria-pressed")).toBe("true");
    expect(restoreButton("Older").disabled).toBe(true);
    expect(restoreButton("Newest").disabled).toBe(false);
    expect(loadMoreButton().disabled).toBe(false);
    expect(host.listCursors).toEqual([]);

    host.pages.set(null, { entries: [FRESH], nextCursor: null });
    const reread = nextList();
    await act(async () => {
      rig.lane.touchDeletions();
      await reread;
    });
    await findPreview("Fresh");

    expect(listedTitles()).toEqual(["Fresh"]);
    expect(host.listCursors).toEqual([null]);
  });

  it("reads nothing for a deletions cue stated during the hold, and reads once when the index returns", async () => {
    await openTwoPages();
    await act(async () => {
      rig.lane.setIndexConfirmed(false);
      await Promise.resolve();
    });

    host.pages.set(null, { entries: [FRESH], nextCursor: null });
    await act(async () => {
      rig.lane.touchDeletions();
      await Promise.resolve();
    });

    expect(indexState()).toBe("held");
    expect(listedTitles()).toEqual(["Newest", "Older"]);
    expect(host.listCursors).toEqual([]);

    const reread = nextList();
    await act(async () => {
      rig.lane.setIndexConfirmed(true);
      await reread;
    });
    await findPreview("Fresh");

    expect(listedTitles()).toEqual(["Fresh"]);
    expect(host.listCursors).toEqual([null]);
  });

  it("reads nothing between epochs, and reads the new epoch's pages once its index is confirmed", async () => {
    await openTwoPages();
    await act(async () => {
      rig.lane.setIndexConfirmed(false);
      await Promise.resolve();
    });
    host.pages.set(null, { entries: [FRESH], nextCursor: null });

    act(() => rig.lane.changeAuthorityEpoch("epoch-2"));
    await settle();

    expect(indexState()).toBe("none");
    expect(host.listCursors).toEqual([]);
    expect(unscopedListData()).toEqual([]);
    expect(screen.queryAllByRole("button", { name: previewName })).toEqual([]);
    expect(restoreButtons()).toEqual([]);
    expect(screen.queryByRole("button", { name: "Load more" })).toBeNull();

    act(() => {
      rig.serveCurrentEpoch();
      rig.lane.setIndexConfirmed(true);
    });
    await findPreview("Fresh");

    expect(indexState()).toBe("active");
    expect(listedTitles()).toEqual(["Fresh"]);
    expect(host.listCursors).toEqual([null]);
    expect(unscopedListData()).toEqual([]);
  });

  it.each(["while the index stands", "while the index is held"])(
    "reads no list once access is lost %s",
    async (when) => {
      await openTwoPages();
      if (when === "while the index is held")
        act(() => rig.lane.setIndexConfirmed(false));
      host.pages.set(null, { entries: [FRESH], nextCursor: null });

      loseAccess();
      await settle();

      expect(indexState()).toBe("none");
      expect(host.listCursors).toEqual([]);
      expect(unscopedListData()).toEqual([]);
      expect(restoreButtons().filter((button) => !button.disabled)).toEqual([]);
    },
  );

  it("reads nothing when mounted before the index first stands", async () => {
    host.mountOnOpen = true;
    host.pages.set(null, { entries: [NEWEST], nextCursor: null });
    rig.lane.setIndexConfirmed(false);
    render(
      <rig.Wrapper>
        <Tile visible />
      </rig.Wrapper>,
    );
    await screen.findByTestId("deleted-artifacts-tile");
    await settle();

    expect(indexState()).toBe("none");
    expect(host.listCursors).toEqual([]);
    expect(unscopedListData()).toEqual([]);

    act(() => rig.lane.setIndexConfirmed(true));
    await findPreview("Newest");

    expect(host.listCursors).toEqual([null]);
    expect(unscopedListData()).toEqual([]);
  });

  it("sends no restore when standing is lost in the turn of the click, and one for a confirmed click", async () => {
    await openOnePage();

    await act(async () => {
      fireEvent.click(restoreButton("Newest"));
      rig.lane.setIndexConfirmed(false);
      await Promise.resolve();
    });
    await settle();

    expect(indexState()).toBe("held");
    expect(host.sentRestores).toEqual([]);

    act(() => rig.lane.setIndexConfirmed(true));
    await waitFor(() => expect(restoreButton("Newest").disabled).toBe(false));
    await act(async () => {
      fireEvent.click(restoreButton("Newest"));
      await Promise.resolve();
    });
    await settle();

    expect(host.sentRestores).toEqual([RESTORE_NEWEST]);
  });

  it.each([
    { name: "nothing changed", page: null, sent: [RESTORE_NEWEST] },
    { name: "the list dropped its deletion", page: [FRESH], sent: [] },
    {
      name: "something else was deleted",
      page: [FRESH, NEWEST],
      sent: [RESTORE_NEWEST],
    },
  ])("decides a queued restore when $name", async ({ page, sent }) => {
    await openOnePage();
    const queue = Promise.withResolvers<void>();
    host.restoreQueue = queue.promise;
    const queued = new Promise<void>((resolve) => {
      host.onRevive = resolve;
    });
    await act(async () => {
      fireEvent.click(restoreButton("Newest"));
      await queued;
    });

    if (page !== null) {
      host.pages.set(null, { entries: page, nextCursor: null });
      await act(async () => {
        rig.lane.touchDeletions();
        await Promise.resolve();
      });
      await findPreview("Fresh");
    }
    await act(async () => {
      queue.resolve();
      await queue.promise;
    });
    await settle();

    expect(host.sentRestores).toEqual(sent);
  });

  // In one turn the tile never draws the hold, so nothing is switched off
  // and on again to ask for the page.
  it.each([
    { name: "drawn", sameTurn: false },
    { name: "over before the tile draws it", sameTurn: true },
  ])(
    "reads the first page again when a hold, $name, passes a queued read",
    async ({ sameTurn }) => {
      host.pages.set(null, { entries: [NEWEST], nextCursor: null });
      const read = queueRead("epic.deletedArtifacts.list");
      render(
        <rig.Wrapper>
          <Tile visible />
        </rig.Wrapper>,
      );
      await act(() => read.queued);

      if (sameTurn) {
        act(() => {
          rig.lane.setIndexConfirmed(false);
          rig.lane.setIndexConfirmed(true);
        });
      } else {
        act(() => rig.lane.setIndexConfirmed(false));
        act(() => rig.lane.setIndexConfirmed(true));
      }
      await act(async () => {
        read.release();
        await Promise.resolve();
      });

      await findPreview("Newest");
      expect(host.listCursors).toEqual([null]);
    },
  );

  it("reads a queued later page again after a hold, and not the pages it has", async () => {
    // The refused page's one automatic retry is taken at once.
    const defaults = rig.queryClient.getDefaultOptions();
    rig.queryClient.setDefaultOptions({
      ...defaults,
      queries: { ...defaults.queries, retryDelay: 0 },
    });
    host.pages.set(null, { entries: [NEWEST], nextCursor: "after-newest" });
    host.pages.set("after-newest", { entries: [OLDER], nextCursor: null });
    render(
      <rig.Wrapper>
        <Tile visible />
      </rig.Wrapper>,
    );
    await findPreview("Newest");
    const read = queueRead("epic.deletedArtifacts.list");
    await act(async () => {
      fireEvent.click(loadMoreButton());
      await read.queued;
    });
    host.listCursors = [];

    act(() => rig.lane.setIndexConfirmed(false));
    act(() => rig.lane.setIndexConfirmed(true));
    await act(async () => {
      read.release();
      await Promise.resolve();
    });

    await findPreview("Older");
    expect(host.listCursors).toEqual(["after-newest"]);
  });

  it("reads a preview again after a hold passes its queued Retry", async () => {
    const defaults = rig.queryClient.getDefaultOptions();
    rig.queryClient.setDefaultOptions({
      ...defaults,
      queries: { ...defaults.queries, retryDelay: 0 },
    });
    host.failPreview = true;
    await openOnePage();
    const pane = within(
      screen.getByRole("region", { name: "Deleted artifact preview" }),
    );
    const retry = await pane.findByRole("button", { name: "Retry" });
    const before = host.previewReads;
    host.failPreview = false;
    const read = queueRead("epic.deletedArtifacts.read");
    await act(async () => {
      fireEvent.click(retry);
      await read.queued;
    });

    act(() => rig.lane.setIndexConfirmed(false));
    act(() => rig.lane.setIndexConfirmed(true));
    await act(async () => {
      read.release();
      await Promise.resolve();
    });
    await settle();

    expect(host.previewReads).toBe(before + 1);
    expect(pane.queryByRole("button", { name: "Retry" })).toBeNull();
  });

  it("does not retry a failed preview while held, and reads it once on Retry after", async () => {
    // The read's one automatic retry is taken at once.
    const defaults = rig.queryClient.getDefaultOptions();
    rig.queryClient.setDefaultOptions({
      ...defaults,
      queries: { ...defaults.queries, retryDelay: 0 },
    });
    host.failPreview = true;
    await openOnePage();
    const pane = screen.getByRole("region", {
      name: "Deleted artifact preview",
    });
    await within(pane).findByRole("button", { name: "Retry" });
    act(() => rig.lane.setIndexConfirmed(false));
    const held = host.previewReads;

    await act(async () => {
      fireEvent.click(within(pane).getByRole("button", { name: "Retry" }));
      await Promise.resolve();
    });
    await settle();

    expect(indexState()).toBe("held");
    expect(host.previewReads).toBe(held);

    // Still failing as the index returns, so the Retry stays to be pressed.
    act(() => rig.lane.setIndexConfirmed(true));
    await settle();
    const retry = (): HTMLButtonElement =>
      within(pane).getByRole<HTMLButtonElement>("button", { name: "Retry" });
    await waitFor(() => expect(retry().disabled).toBe(false));
    host.failPreview = false;
    const returned = host.previewReads;

    await act(async () => {
      fireEvent.click(retry());
      await Promise.resolve();
    });
    await settle();

    expect(host.previewReads).toBe(returned + 1);
  });
});
