import { hostDispatchIsCurrent } from "@traycer/protocol/host-transport/dispatch-lifetime";
import type { ReactNode } from "react";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
  type RenderResult,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EpicSessionContext } from "@/lib/registries/epic-session-registry";
import { absentLaneUnaries } from "@/stores/epics/open-epic/test-support/absent-lane-unaries";
import {
  EDITOR_OF_LIVE_TASK,
  openLaneRig,
  type LaneStateChanges,
} from "@/stores/epics/open-epic/test-support/lane-arm-rig";
import type { OpenedStoreForTest } from "@/stores/epics/open-epic/test-support/open-store-for-test";
import {
  recordNegotiatedHostManifest,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { TabBodySelectedContext } from "@/components/epic-canvas/canvas/tab-body-selected-context";
import { PaneVisibilityContext } from "@/components/epic-tabs/pane-visibility-context";
import { createAppQueryClient } from "@/lib/query-client";
import { makeDeletedArtifactsTileRef } from "@/stores/epics/canvas/tile-schema/deleted-artifacts-tile";
import type { ArtifactIndexSession } from "@/stores/epics/artifact-index/artifact-index-session";
import { ArtifactIndexSessionContext } from "@/stores/epics/artifact-index/artifact-index-session-context";
import { connectedIndexSession } from "@/stores/epics/artifact-index/test-support/index-session-on-lane";
import { WHOLE_LIST_MODE } from "@/stores/epics/open-epic/test-support/whole-list-mode";

/*
 * What the suites of the Deleted tile share, against a host that answers from
 * records (2.0). The real query and mutation hooks run; the host client is the
 * boundary that is faked. Its mocks hold for a suite that imports the tile only
 * through this file.
 */
type Entry = {
  readonly artifactId: string;
  readonly deleteId: string;
  readonly deletedAt: number;
  readonly title: string;
  readonly kind: string;
};

/** The host the tab is on; a case moves it to read as another computer's tab. */
const host = vi.hoisted(() => ({ current: "host-a" }));

const state = vi.hoisted(() => ({
  /** The records page answered for each cursor. */
  pages: new Map<
    string | null,
    { entries: unknown[]; nextCursor: string | null }
  >(),
  listCursors: [] as Array<string | null>,
  /** Cursors the host currently fails to list. */
  failingCursors: new Set<string | null>(),
  holdPage: null as Promise<void> | null,
  holdFirstPage: null as Promise<void> | null,
  /** While set, a list read answers with the pages as they stand when it is sent, not when it is released. */
  answerAtCall: false,
  revives: [] as unknown[],
  /** Answers the next revive sent through `requestWithOptions`, once. */
  nextReviveDispatch: null as
    | null
    | ((
        method: string,
        params: { readonly cursor?: string | null },
        options: { readonly dispatchSignal?: AbortSignal },
      ) => Promise<unknown>),
  /** Every method the tile sent the host, in order. */
  methods: [] as string[],
  /** The answer to a preview read, by `artifactId:deleteId`. */
  previews: new Map<string, unknown>(),
  /** Every preview read the tile sent. */
  previewReads: [] as unknown[],
  /** Called as each preview read reaches the host. */
  onPreviewRead: () => {},
  /** While set, a preview read is not answered until it settles. */
  holdPreview: null as Promise<void> | null,
  canEdit: true,
  selected: true,
  failPreview: false,
  /** While set, what a failing list or preview read fails with. */
  readError: null as Error | null,
  answerRevive: (_params: unknown): Promise<unknown> =>
    Promise.reject(new Error("no revive answer set")),
}));

const listFailure = vi.hoisted(
  () => (): Error => new Error("the host could not list this page"),
);

const hostClient = vi.hoisted(() => {
  const send = (
    method: string,
    params: { readonly cursor?: string | null },
  ): Promise<unknown> => {
    state.methods.push(method);
    if (method === "epic.deletedArtifacts.list") {
      const cursor = params.cursor ?? null;
      state.listCursors.push(cursor);
      if (state.failingCursors.has(cursor))
        return Promise.reject(state.readError ?? listFailure());
      const sentWith = state.answerAtCall
        ? { source: "records", ...state.pages.get(cursor) }
        : null;
      return (
        cursor === null
          ? (state.holdFirstPage ?? Promise.resolve())
          : (state.holdPage ?? Promise.resolve())
      ).then(
        () =>
          sentWith ?? {
            source: "records",
            ...state.pages.get(cursor),
          },
      );
    }
    if (method === "epic.deletedArtifacts.read") {
      state.previewReads.push(params);
      state.onPreviewRead();
      if (state.failPreview)
        return Promise.reject(state.readError ?? new Error("preview failed"));
      const read = params as { artifactId: string; deleteId: string };
      return (state.holdPreview ?? Promise.resolve()).then(
        () =>
          state.previews.get(`${read.artifactId}:${read.deleteId}`) ?? {
            source: "records",
            kind: "unavailable",
            reason: "notStored",
          },
      );
    }
    if (method === "epic.deletedArtifacts.revive") {
      state.revives.push(params);
      return state.answerRevive(params);
    }
    return Promise.resolve({ kind: "unavailable", reason: "unsupported_kind" });
  };
  return {
    getActiveHostId: () => host.current,
    getRequestContextUserId: () => "user-a",
    request: send,
    requestWithSignal: send,
    requestWithOptions: vi.fn(
      (
        method: string,
        params: { readonly cursor?: string | null },
        options: { readonly dispatchSignal?: AbortSignal },
      ): Promise<unknown> => {
        const held = state.nextReviveDispatch;
        if (held !== null && method === "epic.deletedArtifacts.revive") {
          state.nextReviveDispatch = null;
          return held(method, params, options);
        }
        return hostDispatchIsCurrent(options.dispatchSignal ?? null)
          ? send(method, params)
          : Promise.reject(new Error("the dispatch lost standing"));
      },
    ),
  };
});

const toast = vi.hoisted(() => Object.assign(vi.fn(), { error: vi.fn() }));
vi.mock("sonner", () => ({ toast }));
vi.mock("@/hooks/host/use-tab-host-client", () => ({
  useTabHostClient: () => hostClient,
}));
vi.mock("@/components/epic-canvas/hooks/use-tab-host-id", () => ({
  useTabHostId: () => host.current,
}));
vi.mock("@/hooks/epic/use-deleted-artifacts-available", () => ({
  useDeletedArtifactsAvailable: () => true,
}));
vi.mock("@/lib/epic-selectors", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/epic-selectors")>()),
  useEpicPermissionRole: () => (state.canEdit ? "owner" : "viewer"),
}));

import { DeletedArtifactsTile } from "../deleted-artifacts-tile";

export { host, hostClient, listFailure, state, toast };

export const entry = (
  title: string,
  minutesAgo: number,
  kind: string,
): Entry => ({
  artifactId: `artifact-${title}`,
  deleteId: `delete-${title}`,
  deletedAt: 1_700_000_000_000 - minutesAgo * 60_000,
  title,
  kind,
});

export const answer = (
  restored: Entry,
  status: "queued" | "already-live" | "stale" | "waiting-for-text",
) => ({
  source: "records",
  status,
  artifactId: restored.artifactId,
  deleteId: restored.deleteId,
});

type OpenTask = {
  readonly handle: OpenedStoreForTest;
  /** A commit tombstoning `gone`; again for an artifact already tombstoned. */
  readonly deleted: (gone: Entry) => Promise<void>;
  /** A records restore: the journal rotates and the new snapshot lacks the row. */
  readonly restored: (back: Entry) => Promise<void>;
  /** The journal rotates with the same tombstones. */
  readonly replaced: () => Promise<void>;
  /** A commit that changes only the task's title. */
  readonly retitled: (title: string) => Promise<void>;
  /** The task's first snapshot, when the case opened it without one. */
  readonly loadSnapshot: () => Promise<void>;
};

/**
 * A real open-epic store on the state lane, the one the app reads records
 * deletions from. Every delivery is checked on the store, so no case rests on
 * a frame that was dropped.
 */
async function openTask(deleted: readonly Entry[]): Promise<OpenTask> {
  const rig = openLaneRig({ unaries: absentLaneUnaries() });
  const tombstones = new Map<string, Entry>(
    deleted.map((gone) => [gone.artifactId, gone]),
  );
  let epoch = 1;
  let seq = 1;
  let revision = 1;
  const record = (gone: Entry) => ({
    kind: "spec" as const,
    id: gone.artifactId,
    title: gone.title,
    deletedAt: new Date(gone.deletedAt).toISOString(),
    revision,
  });
  const settle = async (): Promise<void> => {
    for (let turn = 0; turn < 3; turn += 1) await rig.handle.flush();
  };
  const held = () =>
    Object.values(rig.handle.store.getState().deletedArtifacts.byId)
      .map((row) => [row.id, row.deletedAt])
      .sort();
  const expected = () =>
    [...tombstones.values()]
      .map((gone) => [gone.artifactId, new Date(gone.deletedAt).toISOString()])
      .sort();
  const deliver = async (frames: () => void): Promise<void> => {
    await act(async () => {
      frames();
      await settle();
    });
    expect(held()).toEqual(expected());
  };
  const snapshot = (basis: "cold" | "authorityEpochChanged"): void => {
    rig.deliverStatusSnapshot(`epoch-${String(epoch)}`, EDITOR_OF_LIVE_TASK);
    rig.deliverStateTombstones(
      `epoch-${String(epoch)}`,
      basis,
      seq,
      [...tombstones.values()].map(record),
    );
  };
  const rotate = (): void => {
    epoch += 1;
    seq = 1;
    snapshot("authorityEpochChanged");
  };
  const commit = (changes: LaneStateChanges): void => {
    seq += 1;
    rig.deliverStateDelta(`epoch-${String(epoch)}`, seq, changes);
  };
  rig.openLaneSockets();
  if (!deferSnapshot) await deliver(() => snapshot("cold"));
  // The wire-facing hold suite exercises the provider's real mode selection.
  // This pagination fixture supplies the mode and drives its rows directly.
  const mode =
    indexSession === null
      ? WHOLE_LIST_MODE
      : {
          ...WHOLE_LIST_MODE,
          pair: "state2Index1" as const,
          authorityEpoch:
            indexSession.store.getState().authorityEpoch ?? "epoch-1",
        };
  rig.handle.store.setState({
    artifactRecordMode: mode,
    artifactRecordDisplayMode: mode,
  });
  return {
    handle: rig.handle,
    loadSnapshot: () => deliver(() => snapshot("cold")),
    deleted: (gone) =>
      deliver(() => {
        tombstones.set(gone.artifactId, gone);
        revision += 1;
        commit({ artifactTombstones: [record(gone)], epicMeta: null });
      }),
    restored: (back) =>
      deliver(() => {
        tombstones.delete(back.artifactId);
        rotate();
      }),
    replaced: () => deliver(rotate),
    retitled: async (title) => {
      await deliver(() => {
        revision += 1;
        commit({
          artifactTombstones: [],
          epicMeta: { revision, meta: { title } },
        });
      });
      expect(rig.handle.store.getState().epic.title).toBe(title);
    },
  };
}

export let queryClient = createAppQueryClient();
export let task: OpenTask;
/** The task's index session while it is read through the lane; `null` reads the projection. */
let indexSession: ArtifactIndexSession | null = null;
/** Whether the next task opens before its first snapshot arrives. */
let deferSnapshot = false;
const indexSessions: ArtifactIndexSession[] = [];

/** Reads the next task through the index lane, over a session closed with the case. */
export async function openIndexSession() {
  const open = await connectedIndexSession("epic-a");
  indexSession = open.session;
  indexSessions.push(open.session);
  return open;
}

/** Opens the next task before its first snapshot arrives. */
export function openBeforeSnapshot(): void {
  deferSnapshot = true;
}

/** Each case's own host answers, query cache and task; a suite calls this once. */
export function resetForEachCase(): void {
  beforeEach(() => {
    toast.mockReset();
    toast.error.mockReset();
    state.pages = new Map();
    state.listCursors = [];
    state.failingCursors = new Set();
    state.holdPage = null;
    state.holdFirstPage = null;
    state.answerAtCall = false;
    state.revives = [];
    state.nextReviveDispatch = null;
    hostClient.requestWithOptions.mockClear();
    state.methods = [];
    state.previews = new Map();
    state.previewReads = [];
    state.onPreviewRead = () => {};
    state.holdPreview = null;
    state.failPreview = false;
    state.readError = null;
    state.canEdit = true;
    state.selected = true;
    queryClient = createAppQueryClient();
    // The app's one retry of a failed read, without its wait.
    queryClient.setDefaultOptions({
      ...queryClient.getDefaultOptions(),
      queries: { ...queryClient.getDefaultOptions().queries, retryDelay: 0 },
    });
    resetNegotiatedManifests();
    host.current = "host-a";
    for (const hostId of ["host-a", "host-b"])
      recordNegotiatedHostManifest(hostId, {
        "epic.deletedArtifacts.list": { major: 2, minor: 0 },
        "epic.deletedArtifacts.read": { major: 1, minor: 0 },
        "epic.deletedArtifacts.revive": { major: 2, minor: 0 },
      });
  });

  afterEach(() => {
    cleanup();
    indexSession = null;
    deferSnapshot = false;
    for (const session of indexSessions.splice(0)) session.dispose();
    task.handle.dispose();
    queryClient.clear();
    resetNegotiatedManifests();
  });
}

export async function renderTile(
  deleted: readonly Entry[],
): Promise<RenderResult> {
  task = await openTask(deleted);
  return mountTile();
}

/** The open task's tile, drawn again from what the query cache holds. */
export function mountTile(): RenderResult {
  return render(tileElement());
}

export function tileElement(): ReactNode {
  return (
    <ArtifactIndexSessionContext value={indexSession}>
      <EpicSessionContext value={task.handle}>
        <QueryClientProvider client={queryClient}>
          <PaneVisibilityContext value>
            <TabBodySelectedContext value={state.selected}>
              <DeletedArtifactsTile
                node={makeDeletedArtifactsTileRef("epic-a", "host-a")}
              />
            </TabBodySelectedContext>
          </PaneVisibilityContext>
        </QueryClientProvider>
      </EpicSessionContext>
    </ArtifactIndexSessionContext>
  );
}

/** The revives sent through `requestWithOptions`, which list reads share. */
export const reviveDispatches = () =>
  hostClient.requestWithOptions.mock.calls.filter(
    ([method]) => method === "epic.deletedArtifacts.revive",
  );

export const previewName = /^Preview deleted artifact /;
export const listedTitles = (): string[] =>
  screen
    .getAllByRole("button", { name: previewName })
    .map((button) =>
      (button.getAttribute("aria-label") ?? "").replace(previewName, ""),
    );
export const find = (title: string): Promise<HTMLElement> =>
  screen.findByRole("button", { name: `Preview deleted artifact ${title}` });

export async function row(title: string): Promise<HTMLElement> {
  const parent = (await find(title)).parentElement;
  if (parent === null) throw new Error(`no row for ${title}`);
  return parent;
}

export const disabledRestoreIn = (element: HTMLElement): Promise<HTMLElement> =>
  within(element).findByText("Restore artifact", {
    selector: "button[disabled]",
  });

export const restoreIn = (element: HTMLElement): HTMLElement =>
  within(element).getByRole("button", { name: "Restore artifact" });

export const loadMore = (): HTMLElement | null =>
  screen.queryByRole("button", { name: "Load more" });

export const loadMoreButton = (): HTMLElement => {
  const button = loadMore();
  if (button === null) throw new Error("no Load more button");
  return button;
};

/** The task's work runs out: every delivery and read it has made has landed. */
export const idle = async (): Promise<void> => {
  await act(async () => {
    await task.handle.flush();
  });
  await act(async () => {
    await task.handle.flush();
  });
};

export async function settled(): Promise<void> {
  await waitFor(() => expect(queryClient.isFetching()).toBe(0));
  await idle();
}

export async function expectActionable(
  titles: readonly string[],
): Promise<void> {
  await waitFor(() => expect(listedTitles()).toEqual(titles));
  for (const title of titles) {
    expect((await find(title)).hasAttribute("disabled")).toBe(false);
    expect(restoreIn(await row(title)).hasAttribute("disabled")).toBe(false);
  }
  expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
}

export const loadMoreError = "Couldn't load more deleted artifacts.";

type TaskChange = "snapshot" | "deletion" | "restore" | "authority";

// A deletion or restore reaches the task only after its first snapshot; a
// new authority may arrive at any point.
const changeOrders: readonly (readonly TaskChange[])[] = (
  [
    ["snapshot", "deletion", "restore"],
    ["snapshot", "restore", "deletion"],
  ] as const
).flatMap((order) =>
  [0, 1, 2, 3].map((at): readonly TaskChange[] => [
    ...order.slice(0, at),
    "authority",
    ...order.slice(at),
  ]),
);

/** Every order of changes, with `failure` at each of its steps in turn. */
export function describeChangeOrders(
  failure: "failed Load more" | "failed refresh",
): void {
  describe("the Deleted tile across a whole-list refresh", () => {
    const newest = entry("Newest", 1, "spec");
    const older = entry("Older", 2, "spec");
    const failureCases = changeOrders.flatMap((changes) =>
      changes.map((_, at) => ({
        changes,
        failure,
        at,
        order: changes.join(", "),
      })),
    );

    it.each(failureCases)(
      "ends current through $order with a $failure at change $at",
      async ({ changes, at }) => {
        const latest = entry("Latest", 0, "spec");
        const behind = entry("Behind", 3, "spec");
        let listed = [newest, older];
        let cursor = "c0";
        const answerWith = (next: string): void => {
          cursor = next;
          state.pages.set(null, { entries: listed, nextCursor: cursor });
          state.pages.set(cursor, { entries: [behind], nextCursor: null });
        };
        answerWith(cursor);
        openBeforeSnapshot();
        await renderTile(listed);
        await find("Older");

        for (const [step, change] of changes.entries()) {
          if (step === at && failure === "failed Load more") {
            state.failingCursors.add(cursor);
            fireEvent.click(loadMoreButton());
            await screen.findByText(loadMoreError);
            await settled();
            state.failingCursors.clear();
          }
          if (change === "deletion") listed = [latest, ...listed];
          if (change === "restore")
            listed = listed.filter((row) => row !== older);
          answerWith(`c${String(step + 1)}`);
          const failsHere = step === at && failure === "failed refresh";
          if (failsHere) state.failingCursors.add(null);

          if (change === "snapshot") await task.loadSnapshot();
          else if (change === "deletion") await task.deleted(latest);
          else if (change === "restore") await task.restored(older);
          else {
            const mode = { ...WHOLE_LIST_MODE, authorityEpoch: "epoch-2" };
            act(() => {
              task.handle.store.setState({
                artifactRecordMode: mode,
                artifactRecordDisplayMode: mode,
              });
            });
          }

          if (failsHere) {
            const retry = await screen.findByRole("button", { name: "Retry" });
            await settled();
            state.failingCursors.clear();
            fireEvent.click(retry);
            await waitFor(() =>
              expect(
                screen.queryByRole("button", { name: "Retry" }),
              ).toBeNull(),
            );
          }
          await settled();
          await expectActionable(listed.map((entry) => entry.title));
        }

        await expectActionable(["Latest", "Newest"]);
        expect(screen.queryByText(loadMoreError)).toBeNull();
        expect(loadMoreButton().hasAttribute("disabled")).toBe(false);
        fireEvent.click(loadMoreButton());
        await find("Behind");
        expect(state.listCursors.at(-1)).toBe(cursor);
      },
    );
  });
}
